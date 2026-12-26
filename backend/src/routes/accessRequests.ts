import { Router, Request, Response } from "express";
import prisma from "../prisma";
import { isProviderRole, providerOf } from "../auth/roles";
import {
  notifyAccessRequest,
  notifyAccessGranted,
  notifyAccessDenied,
} from "../utils/notifications";

const router = Router();

function authenticatedWallet(req: Request): string | null {
  const wallet = (req as Request & { user?: { walletAddress?: unknown } }).user
    ?.walletAddress;
  return typeof wallet === "string" ? wallet : null;
}

// Create a new access request
router.post("/", async (req: Request, res: Response) => {
  try {
    const { patientId, reason, expiresAt } = req.body;
    const requester = authenticatedWallet(req);

    if (!patientId || !requester) {
      return res.status(400).json({
        error: "patientId is required",
      });
    }

    // The requester's role comes from the provider registration on the server, not from the request body
    const provider = await providerOf(requester);
    if (!provider || !isProviderRole(provider.role)) {
      return res
        .status(403)
        .json({ error: "Only registered providers can request access" });
    }
    // A pending or rejected registration cannot act as a provider yet
    if (provider.verificationStatus !== "verified") {
      return res.status(403).json({
        error: "Only verified providers can request access",
      });
    }
    const role = provider.role;

    // Verify patient exists
    const patient = await prisma.patient.findUnique({
      where: { id: patientId },
    });
    if (!patient) {
      return res.status(404).json({ error: "Patient not found" });
    }

    // Set default expiration (7 days from now)
    const defaultExpiration = new Date();
    defaultExpiration.setDate(defaultExpiration.getDate() + 7);

    const accessRequest = await prisma.accessRequest.create({
      data: {
        patientId,
        requester,
        role,
        reason: reason || null,
        status: "pending",
        expiresAt: expiresAt ? new Date(expiresAt) : defaultExpiration,
      },
    });

    // Create audit event
    await prisma.auditEvent.create({
      data: {
        patientId,
        accessor: requester,
        action: "request_access",
        success: true,
        reason: "Access request submitted",
        metadata: { requestId: accessRequest.id, role },
      },
    });

    // Send notification to patient
    await notifyAccessRequest(
      patient.wallet,
      requester,
      role,
      accessRequest.id
    );

    res.status(201).json(accessRequest);
  } catch {
    res.status(500).json({ error: "Failed to create access request" });
  }
});

// List access requests (filter by patientId or requester or status)
router.get("/", async (req: Request, res: Response) => {
  try {
    const wallet = authenticatedWallet(req);
    if (!wallet) {
      return res.status(403).json({ error: "Authenticated wallet required" });
    }
    const { patientId, requester, status } = req.query;
    if (requester && String(requester) !== wallet) {
      return res
        .status(403)
        .json({ error: "Cannot list another requester's requests" });
    }

    const where: any = {};
    if (status) where.status = String(status);

    if (patientId) {
      const patient = await prisma.patient.findUnique({
        where: { id: String(patientId) },
        select: { wallet: true },
      });
      if (!patient) {
        return res.status(404).json({ error: "Patient not found" });
      }
      where.patientId = String(patientId);
      if (patient.wallet !== wallet) {
        where.requester = wallet;
      }
    } else {
      where.OR = [{ requester: wallet }, { patient: { wallet } }];
    }

    const requests = await prisma.accessRequest.findMany({
      where,
      include: {
        patient: {
          select: {
            id: true,
            wallet: true,
            name: true,
          },
        },
      },
      orderBy: { requestedAt: "desc" },
    });

    res.json(requests);
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Get a specific access request
router.get("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const request = await prisma.accessRequest.findUnique({
      where: { id },
      include: {
        patient: {
          select: {
            id: true,
            wallet: true,
            name: true,
          },
        },
      },
    });

    if (!request) {
      return res.status(404).json({ error: "Access request not found" });
    }
    const wallet = authenticatedWallet(req);
    if (wallet !== request.requester && wallet !== request.patient.wallet) {
      return res.status(403).json({
        error:
          "Only the patient owner or request requester can view this request",
      });
    }

    res.json(request);
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Approve an access request
router.post(
  "/:id([0-9a-fA-F-]+)/approve",
  async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const wallet = authenticatedWallet(req);
      const { allowedTypes, grantExpiresAt } = req.body;

      const request = await prisma.accessRequest.findUnique({ where: { id } });
      if (!request) {
        return res.status(404).json({ error: "Access request not found" });
      }

      const patient = await prisma.patient.findUnique({
        where: { id: request.patientId },
      });
      if (!patient) return res.status(404).json({ error: "Patient not found" });
      if (wallet !== patient.wallet) {
        return res
          .status(403)
          .json({ error: "Only the patient can approve access requests" });
      }

      if (request.status !== "pending") {
        return res.status(400).json({
          error: `Request already ${request.status}`,
        });
      }

      // Update request status
      const updatedRequest = await prisma.accessRequest.update({
        where: { id },
        data: { status: "approved" },
      });

      // Create AccessGrantOffchain record
      const grantExpiration = grantExpiresAt
        ? new Date(grantExpiresAt)
        : request.expiresAt;

      const grant = await prisma.accessGrantOffchain.create({
        data: {
          patientId: request.patientId,
          provider: request.requester,
          role: request.role,
          allowedTypes: allowedTypes || "all",
          expiresAt: grantExpiration,
        },
      });

      // Get patient info for notification
      // Create audit event
      await prisma.auditEvent.create({
        data: {
          patientId: request.patientId,
          accessor: wallet!,
          action: "approve_access_request",
          success: true,
          reason: "Access request approved",
          metadata: {
            requestId: id,
            requester: request.requester,
            role: request.role,
            allowedTypes: allowedTypes || "all",
          },
        },
      });

      // Send notification
      if (patient) {
        await notifyAccessGranted(
          patient.wallet,
          request.requester,
          allowedTypes || "all",
          grant.id
        );
      }

      res.json({
        success: true,
        request: updatedRequest,
        message: "Access request approved and grant created",
      });
    } catch {
      res.status(500).json({ error: "Failed to approve access request" });
    }
  }
);

// Deny an access request
router.post("/:id/deny", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const wallet = authenticatedWallet(req);
    const { reason } = req.body;

    const request = await prisma.accessRequest.findUnique({ where: { id } });
    if (!request) {
      return res.status(404).json({ error: "Access request not found" });
    }

    const patient = await prisma.patient.findUnique({
      where: { id: request.patientId },
    });
    if (!patient) return res.status(404).json({ error: "Patient not found" });
    if (wallet !== patient.wallet) {
      return res
        .status(403)
        .json({ error: "Only the patient can deny access requests" });
    }

    if (request.status !== "pending") {
      return res.status(400).json({
        error: `Request already ${request.status}`,
      });
    }

    // Update request status
    const updatedRequest = await prisma.accessRequest.update({
      where: { id },
      data: {
        status: "denied",
        reason: reason || request.reason,
      },
    });

    // Get patient info for notification
    // Create audit event
    await prisma.auditEvent.create({
      data: {
        patientId: request.patientId,
        accessor: wallet!,
        action: "deny_access_request",
        success: true,
        reason: "Access request denied",
        metadata: {
          requestId: id,
          requester: request.requester,
          role: request.role,
        },
      },
    });

    // Send notification
    if (patient) {
      await notifyAccessDenied(patient.wallet, request.requester, id);
    }

    res.json({
      success: true,
      request: updatedRequest,
      message: "Access request denied",
    });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

// Batch approve multiple access requests
router.post("/batch/approve", async (req: Request, res: Response) => {
  try {
    const wallet = authenticatedWallet(req);
    const { requestIds, allowedTypes, grantExpiresAt } = req.body;

    if (
      !wallet ||
      !Array.isArray(requestIds) ||
      requestIds.length === 0 ||
      requestIds.length > 100 ||
      requestIds.some((id: unknown) => typeof id !== "string") ||
      new Set(requestIds).size !== requestIds.length
    ) {
      return res.status(400).json({
        error: "A unique requestIds array of 1 to 100 IDs is required",
      });
    }

    const requests = await prisma.accessRequest.findMany({
      where: { id: { in: requestIds } },
      include: { patient: { select: { wallet: true } } },
    });
    if (requests.length !== requestIds.length) {
      return res
        .status(404)
        .json({ error: "One or more access requests were not found" });
    }
    if (requests.some((request) => request.patient.wallet !== wallet)) {
      return res.status(403).json({
        error: "Only each request's patient owner can approve it",
      });
    }
    if (requests.some((request) => request.status !== "pending")) {
      return res.status(400).json({
        error: "All access requests must be pending",
      });
    }

    await prisma.$transaction(async (tx) => {
      for (const request of requests) {
        const grantExpiration = grantExpiresAt
          ? new Date(grantExpiresAt)
          : request.expiresAt;
        await tx.accessRequest.update({
          where: { id: request.id },
          data: { status: "approved" },
        });
        await tx.accessGrantOffchain.create({
          data: {
            patientId: request.patientId,
            provider: request.requester,
            role: request.role,
            allowedTypes: allowedTypes || "all",
            expiresAt: grantExpiration,
          },
        });
        await tx.auditEvent.create({
          data: {
            patientId: request.patientId,
            accessor: wallet,
            action: "approve_access_request",
            success: true,
            reason: "Batch access request approved",
            metadata: {
              requestId: request.id,
              role: request.role,
              batch: true,
            },
          },
        });
      }
    });

    await Promise.all(
      requests.map((request) =>
        notifyAccessGranted(
          request.patient.wallet,
          request.requester,
          allowedTypes || "all",
          request.id
        )
      )
    );

    res.json({ approved: requests.length, failed: 0 });
  } catch (err) {
    res.status(500).json({ error: "Failed to approve access requests" });
  }
});

// Cancel an access request (by requester)
router.delete("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const wallet = authenticatedWallet(req);

    const request = await prisma.accessRequest.findUnique({ where: { id } });
    if (!request) {
      return res.status(404).json({ error: "Access request not found" });
    }
    if (wallet !== request.requester) {
      return res
        .status(403)
        .json({ error: "Only the request requester can cancel this request" });
    }

    if (request.status !== "pending") {
      return res.status(400).json({
        error: "Can only cancel pending requests",
      });
    }

    // Update status to cancelled
    const updatedRequest = await prisma.accessRequest.update({
      where: { id },
      data: { status: "cancelled" },
    });

    // Create audit event
    await prisma.auditEvent.create({
      data: {
        patientId: request.patientId,
        accessor: wallet!,
        action: "cancel_access_request",
        success: true,
        reason: "Access request cancelled",
        metadata: { requestId: id },
      },
    });

    res.json({
      success: true,
      request: updatedRequest,
      message: "Access request cancelled",
    });
  } catch {
    res.status(500).json({ error: "Failed to cancel access request" });
  }
});

export default router;

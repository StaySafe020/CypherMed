import { Router, Request, Response } from "express";
import prisma from "../prisma";
import {
  notifyAccessGranted,
  notifyAccessRevoked,
} from "../utils/notifications";

const router = Router();

function authenticatedWallet(req: Request): string | null {
  const wallet = (req as Request & { user?: { walletAddress?: unknown } }).user
    ?.walletAddress;
  return typeof wallet === "string" ? wallet : null;
}

async function activeGrant(
  patientId: string,
  wallet: string
): Promise<boolean> {
  const grant = await prisma.accessGrantOffchain.findFirst({
    where: {
      patientId,
      provider: wallet,
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    },
    select: { id: true },
  });
  return !!grant;
}

async function accessiblePatientIds(wallet: string): Promise<string[]> {
  const [owner, grants] = await Promise.all([
    prisma.patient.findUnique({
      where: { wallet },
      select: { id: true },
    }),
    prisma.accessGrantOffchain.findMany({
      where: {
        provider: wallet,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      select: { patientId: true },
    }),
  ]);
  return [
    ...new Set([
      ...(owner ? [owner.id] : []),
      ...grants.map((g) => g.patientId),
    ]),
  ];
}

// List only the signed-in wallet's patient profile and actively granted patients.
router.get("/", async (req: Request, res: Response) => {
  try {
    const wallet = authenticatedWallet(req);
    if (!wallet) {
      return res.status(403).json({ error: "Authenticated wallet required" });
    }
    const { search, wallet: requestedWallet, limit, offset } = req.query;
    if (requestedWallet && String(requestedWallet) !== wallet) {
      return res
        .status(403)
        .json({ error: "Cannot list another wallet's profile" });
    }

    const accessibleIds = await accessiblePatientIds(wallet);
    const where: any = { id: { in: accessibleIds } };

    if (search) {
      where.OR = [
        { name: { contains: String(search), mode: "insensitive" } },
        { wallet: { contains: String(search), mode: "insensitive" } },
      ];
    }

    const take = Math.min(
      Math.max(parseInt(String(limit || 100), 10) || 100, 1),
      100
    );
    const skip = Math.max(parseInt(String(offset || 0), 10) || 0, 0);

    const [patients, total] = await Promise.all([
      prisma.patient.findMany({
        where,
        take,
        skip,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          wallet: true,
          name: true,
          dob: true,
          emergencyContact: true,
          createdAt: true,
        },
      }),
      prisma.patient.count({ where }),
    ]);

    res.json({
      patients: patients.map((patient) =>
        patient.wallet === wallet
          ? patient
          : { id: patient.id, wallet: patient.wallet, name: patient.name }
      ),
      pagination: {
        limit: take,
        offset: skip,
        total,
      },
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Get a profile only for its owner or a wallet with an active access grant.
router.get("/:identifier", async (req: Request, res: Response) => {
  try {
    const wallet = authenticatedWallet(req);
    if (!wallet) {
      return res.status(403).json({ error: "Authenticated wallet required" });
    }
    const { identifier } = req.params;
    let patient = await prisma.patient.findUnique({
      where: { id: identifier },
    });
    if (!patient) {
      patient = await prisma.patient.findUnique({
        where: { wallet: identifier },
      });
    }
    if (!patient) return res.status(404).json({ error: "Patient not found" });

    const isOwner = patient.wallet === wallet;
    if (!isOwner && !(await activeGrant(patient.id, wallet))) {
      return res.status(403).json({
        error:
          "Only the patient owner or an active grantee can view this profile",
      });
    }

    const response: Record<string, unknown> = isOwner
      ? { ...patient }
      : { id: patient.id, wallet: patient.wallet, name: patient.name };
    if (isOwner) {
      response._count = await prisma.patient
        .findUnique({
          where: { id: patient.id },
          select: {
            _count: {
              select: {
                records: true,
                accessRequests: true,
                AccessGrantOffchain: true,
                AuditEvent: true,
              },
            },
          },
        })
        .then((result) => result?._count);
    }

    if (req.query.includeRecords === "true") {
      const grant = isOwner
        ? null
        : await prisma.accessGrantOffchain.findFirst({
            where: {
              patientId: patient.id,
              provider: wallet,
              OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
            },
            select: { allowedTypes: true },
          });
      const allowedTypes =
        grant?.allowedTypes
          ?.split(",")
          .map((type) => type.trim())
          .filter(Boolean) ?? [];
      response.records = await prisma.record.findMany({
        where: {
          patientId: patient.id,
          ...(!isOwner && !allowedTypes.includes("all")
            ? { recordType: { in: allowedTypes } }
            : {}),
        },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: {
          id: true,
          patientId: true,
          recordType: true,
          dataHash: true,
          storagePath: true,
          createdAt: true,
          updatedAt: true,
        },
      });
    }

    if (req.query.includeAccessGrants === "true") {
      if (!isOwner) {
        return res.status(403).json({
          error: "Only the patient owner can view access grants",
        });
      }
      const [grants, accessRequests] = await Promise.all([
        prisma.accessGrantOffchain.findMany({
          where: { patientId: patient.id },
          orderBy: { grantedAt: "desc" },
        }),
        prisma.accessRequest.findMany({
          where: { patientId: patient.id, status: "pending" },
          orderBy: { requestedAt: "desc" },
        }),
      ]);
      response.AccessGrantOffchain = grants;
      response.accessRequests = accessRequests;
    }

    res.json(response);
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Register a new patient
router.post("/", async (req: Request, res: Response) => {
  try {
    const { wallet, name, dob, emergencyContact } = req.body;
    const authenticated = authenticatedWallet(req);

    if (!wallet || !name || !dob) {
      return res.status(400).json({
        error: "wallet, name and dob are required",
      });
    }
    if (wallet !== authenticated) {
      return res.status(403).json({
        error: "A wallet can only register its own patient profile",
      });
    }

    // Check if wallet already exists
    const existing = await prisma.patient.findUnique({
      where: { wallet },
    });

    if (existing) {
      return res.status(409).json({
        error: "Patient with this wallet already exists",
      });
    }

    const patient = await prisma.patient.create({
      data: {
        wallet,
        name,
        dob: new Date(dob),
        emergencyContact: emergencyContact || null,
      },
    });

    // Create initial audit event
    await prisma.auditEvent.create({
      data: {
        patientId: patient.id,
        accessor: authenticated!,
        action: "register",
        success: true,
        metadata: {
          note: "Patient registered",
          registeredAt: new Date().toISOString(),
        },
      },
    });

    res.status(201).json({ patient });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Update patient profile
router.patch("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { name, dob, emergencyContact } = req.body;

    const existing = await prisma.patient.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: "Patient not found" });
    }
    if (existing.wallet !== authenticatedWallet(req)) {
      return res
        .status(403)
        .json({ error: "Only the patient owner can update this profile" });
    }

    const updated = await prisma.patient.update({
      where: { id },
      data: {
        name: name ?? existing.name,
        dob: dob ? new Date(dob) : existing.dob,
        emergencyContact:
          emergencyContact !== undefined
            ? emergencyContact
            : existing.emergencyContact,
      },
    });

    // Create audit event
    await prisma.auditEvent.create({
      data: {
        patientId: updated.id,
        accessor: authenticatedWallet(req)!,
        action: "update_profile",
        success: true,
        metadata: { note: "Patient profile updated" },
      },
    });

    res.json(updated);
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Delete patient (soft delete via metadata would require schema change)
router.delete("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { confirm } = req.body;

    if (!confirm) {
      return res.status(400).json({
        error: "Confirmation required. Send { confirm: true } to delete.",
      });
    }

    const existing = await prisma.patient.findUnique({ where: { id } });
    if (!existing) {
      return res.status(404).json({ error: "Patient not found" });
    }
    if (existing.wallet !== authenticatedWallet(req)) {
      return res
        .status(403)
        .json({ error: "Only the patient owner can delete this profile" });
    }

    // Create final audit event before deletion
    await prisma.auditEvent.create({
      data: {
        patientId: existing.id,
        accessor: authenticatedWallet(req)!,
        action: "delete_account",
        success: true,
        metadata: {
          note: "Patient account deleted",
          deletedAt: new Date().toISOString(),
        },
      },
    });

    // Note: This will cascade delete records, access requests, etc.
    // In production, you might want to implement soft delete
    await prisma.patient.delete({ where: { id } });

    res.json({ ok: true, deleted: true });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Grant access to a provider (consent management)
router.post("/:id/grant-access", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { provider, role, allowedTypes, expiresAt } = req.body;

    if (!provider || !role) {
      return res.status(400).json({
        error: "provider and role are required",
      });
    }

    const patient = await prisma.patient.findUnique({ where: { id } });
    if (!patient) {
      return res.status(404).json({ error: "Patient not found" });
    }

    if (authenticatedWallet(req) !== patient.wallet) {
      return res
        .status(403)
        .json({ error: "Only the patient can grant access" });
    }

    // Valid roles
    const validRoles = ["Doctor", "Hospital", "Insurer", "EmergencyResponder"];
    if (!validRoles.includes(role)) {
      return res.status(400).json({
        error: `Invalid role. Must be one of: ${validRoles.join(", ")}`,
      });
    }

    const grant = await prisma.accessGrantOffchain.create({
      data: {
        patientId: id,
        provider,
        role,
        allowedTypes: allowedTypes || "all",
        expiresAt: expiresAt ? new Date(expiresAt) : null,
      },
    });

    // Create audit event
    await prisma.auditEvent.create({
      data: {
        patientId: id,
        accessor: authenticatedWallet(req)!,
        action: "grant_access",
        success: true,
        metadata: {
          note: "Access granted to provider",
          grantId: grant.id,
          provider,
          role,
          allowedTypes: allowedTypes || "all",
        },
      },
    });

    // Send notification
    await notifyAccessGranted(
      patient.wallet,
      provider,
      allowedTypes || "all",
      grant.id
    );

    res.status(201).json(grant);
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Revoke access from a provider
router.delete(
  "/:id/revoke-access/:grantId",
  async (req: Request, res: Response) => {
    try {
      const { id, grantId } = req.params;
      const patient = await prisma.patient.findUnique({ where: { id } });
      if (!patient) {
        return res.status(404).json({ error: "Patient not found" });
      }

      if (authenticatedWallet(req) !== patient.wallet) {
        return res
          .status(403)
          .json({ error: "Only the patient can revoke access" });
      }

      const grant = await prisma.accessGrantOffchain.findUnique({
        where: { id: grantId },
      });

      if (!grant) {
        return res.status(404).json({ error: "Access grant not found" });
      }

      if (grant.patientId !== id) {
        return res.status(403).json({
          error: "This access grant does not belong to this patient",
        });
      }

      await prisma.accessGrantOffchain.delete({ where: { id: grantId } });

      // Create audit event
      await prisma.auditEvent.create({
        data: {
          patientId: id,
          accessor: authenticatedWallet(req)!,
          action: "revoke_access",
          success: true,
          metadata: {
            note: "Access revoked from provider",
            grantId,
            provider: grant.provider,
            role: grant.role,
          },
        },
      });

      // Send notification
      await notifyAccessRevoked(patient.wallet, grant.provider, grantId);

      res.json({ ok: true, revoked: true });
    } catch (err: any) {
      res.status(500).json({ error: err.message || String(err) });
    }
  }
);

// Get patient's access grants (who can access their data)
router.get("/:id/access-grants", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { active } = req.query;

    const patient = await prisma.patient.findUnique({ where: { id } });
    if (!patient) {
      return res.status(404).json({ error: "Patient not found" });
    }
    if (patient.wallet !== authenticatedWallet(req)) {
      return res
        .status(403)
        .json({ error: "Only the patient owner can view access grants" });
    }

    let where: any = { patientId: id };

    // Filter for active grants only (not expired)
    if (active === "true") {
      where.OR = [{ expiresAt: null }, { expiresAt: { gt: new Date() } }];
    }

    const grants = await prisma.accessGrantOffchain.findMany({
      where,
      orderBy: { grantedAt: "desc" },
    });

    res.json({ grants });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Search only the signed-in wallet's own profile and actively granted patients.
router.post("/search", async (req: Request, res: Response) => {
  try {
    const wallet = authenticatedWallet(req);
    if (!wallet) {
      return res.status(403).json({ error: "Authenticated wallet required" });
    }
    const { query, searchBy, limit, offset } = req.body;

    if (!query) {
      return res.status(400).json({ error: "query is required" });
    }

    const take = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const skip = Math.max(Number(offset) || 0, 0);

    const where: any = {
      id: { in: await accessiblePatientIds(wallet) },
    };

    if (searchBy === "wallet") {
      where.wallet = { contains: query, mode: "insensitive" };
    } else if (searchBy === "name") {
      where.name = { contains: query, mode: "insensitive" };
    } else {
      where.OR = [
        { name: { contains: query, mode: "insensitive" } },
        { wallet: { contains: query, mode: "insensitive" } },
      ];
    }

    const patients = await prisma.patient.findMany({
      where,
      take,
      skip,
      select: {
        id: true,
        wallet: true,
        name: true,
      },
      orderBy: { name: "asc" },
    });

    const total = await prisma.patient.count({ where });

    res.json({
      results: patients,
      pagination: {
        limit: take,
        offset: skip,
        total,
      },
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

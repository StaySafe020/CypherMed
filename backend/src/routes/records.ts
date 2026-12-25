import { Router, Request, Response, RequestHandler } from "express";
import prisma from "../prisma";
import {
  upload,
  getFilePath,
  fileExists,
  deleteFile,
  readFile,
  getFileMetadata,
  saveEncryptedFile,
} from "../utils/storage";
import { hashData } from "../utils/encryption";
import {
  notifyRecordCreated,
  notifyRecordUpdated,
  notifyRecordAccessed,
} from "../utils/notifications";

const router = Router();

const uploadRecordFile: RequestHandler = (req, res, next) => {
  upload.single("file")(req, res, (error) => {
    if (error) {
      return res.status(400).json({
        error:
          "Invalid file upload. Medical record files must be client-encrypted ciphertext.",
      });
    }
    next();
  });
};

router.use((req, res, next) => {
  if (Object.prototype.hasOwnProperty.call(req.query, "decryptionKey")) {
    return res.status(400).json({
      error:
        "decryptionKey query parameters are not supported; decrypt ciphertext client-side",
    });
  }
  next();
});

// Valid record types
const RECORD_TYPES = [
  "General",
  "Prescription",
  "LabResult",
  "VisitSummary",
  "Immunization",
  "Imaging",
  "Allergy",
  "Surgery",
  "Diagnosis",
];

const ENCRYPTION_ALGORITHM = "AES-256-GCM";
const MAX_KEY_REFERENCE_LENGTH = 256;

interface EncryptionMetadata extends Record<string, string> {
  algorithm: typeof ENCRYPTION_ALGORITHM;
  nonce: string;
  keyReference: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBase64(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      value
    )
  ) {
    return false;
  }

  return Buffer.from(value, "base64").toString("base64") === value;
}

function getEncryptionMetadata(body: Record<string, unknown>): EncryptionMetadata | null {
  if (
    body.algorithm !== ENCRYPTION_ALGORITHM ||
    !isBase64(body.nonce) ||
    Buffer.from(body.nonce, "base64").length !== 12 ||
    typeof body.keyReference !== "string" ||
    body.keyReference.trim().length === 0 ||
    body.keyReference.length > MAX_KEY_REFERENCE_LENGTH ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(body.keyReference)
  ) {
    return null;
  }

  return {
    algorithm: ENCRYPTION_ALGORITHM,
    nonce: body.nonce,
    keyReference: body.keyReference,
  };
}

function hasUnsupportedRecordFields(
  body: Record<string, unknown>,
  allowedFields: string[]
): boolean {
  return Object.keys(body).some(
    (key) => !allowedFields.includes(key)
  );
}

function safeRecordMetadata(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) return {};

  const safe: Record<string, unknown> = {};
  const encryption = value.encryption;
  let validEncryption: EncryptionMetadata | null = null;
  if (isRecord(encryption)) {
    validEncryption = getEncryptionMetadata(encryption);
    if (validEncryption) safe.encryption = validEncryption;
  }

  if (validEncryption && isBase64(value.encryptedPayload)) {
    safe.encryptedPayload = value.encryptedPayload;
  }
  if (isRecord(value.fileInfo) && typeof value.fileInfo.size === "number") {
    safe.fileInfo = { size: value.fileInfo.size };
  }
  if (value.deleted === true) {
    safe.deleted = true;
    if (typeof value.deletedAt === "string") safe.deletedAt = value.deletedAt;
  }

  return safe;
}

function withSafeRecordMetadata<T extends { metadata: unknown }>(record: T): T {
  return { ...record, metadata: safeRecordMetadata(record.metadata) };
}

function authenticatedWallet(req: Request): string | null {
  return (req as any).user?.walletAddress || null;
}

async function isPatientOwner(req: Request, patientId: string): Promise<boolean> {
  const wallet = authenticatedWallet(req);
  if (!wallet) return false;

  const patient = await prisma.patient.findUnique({
    where: { id: patientId },
    select: { wallet: true },
  });
  return patient?.wallet === wallet;
}

async function canAccessRecord(
  req: Request,
  patientId: string,
  recordType: string,
  recordId?: string
): Promise<boolean> {
  const wallet = authenticatedWallet(req);
  const patient = await prisma.patient.findUnique({
    where: { id: patientId },
    select: { wallet: true },
  });

  if (wallet && patient?.wallet === wallet) return true;

  const grant = wallet
    ? await prisma.accessGrantOffchain.findFirst({
        where: {
          patientId,
          provider: wallet,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
      })
    : null;

  const allowedTypes =
    grant?.allowedTypes
      ?.split(",")
      .map((type) => type.trim())
      .filter(Boolean) || [];
  const allowed =
    !!grant &&
    (allowedTypes.includes("all") ||
      (recordType === "all"
        ? allowedTypes.length > 0
        : allowedTypes.includes(recordType)));

  if (!allowed && wallet) {
    await prisma.auditEvent.create({
      data: {
        patientId,
        recordId,
        accessor: wallet,
        action: recordId ? "view" : "list",
        success: false,
        reason: "No active access grant for this record",
      },
    });
  }

  return allowed;
}

// Validate record type
function isValidRecordType(type: string): boolean {
  return RECORD_TYPES.includes(type);
}

// Store only ciphertext supplied by the client; the API does not encrypt or decrypt records.
router.post("/", uploadRecordFile, async (req: Request, res: Response) => {
  let keepUploadedFile = false;
  let newStoragePath: string | null = null;
  try {
    const body = req.body || {};
    const { patientId, recordType, encryptedPayload } = body;

    if (
      hasUnsupportedRecordFields(body, [
        "patientId",
        "recordType",
        "algorithm",
        "nonce",
        "keyReference",
        "encryptedPayload",
      ])
    ) {
      return res.status(400).json({
        error:
          "Only patientId, recordType, algorithm, nonce, keyReference, and encryptedPayload are accepted; plaintext fields and arbitrary metadata are rejected.",
      });
    }

    if (!patientId || !recordType) {
      return res
        .status(400)
        .json({ error: "patientId and recordType are required" });
    }

    // Validate record type
    if (!isValidRecordType(recordType)) {
      return res.status(400).json({
        error: `Invalid recordType. Must be one of: ${RECORD_TYPES.join(", ")}`,
      });
    }

    // Verify patient exists
    const patient = await prisma.patient.findUnique({
      where: { id: patientId },
    });
    if (!patient) {
      return res.status(404).json({ error: "Patient not found" });
    }
    if (patient.wallet !== authenticatedWallet(req)) {
      return res
        .status(403)
        .json({ error: "Only the patient owner can create records" });
    }

    const encryption = getEncryptionMetadata(body);
    if (!encryption) {
      return res
        .status(400)
        .json({
          error:
            "algorithm AES-256-GCM, a 12-byte base64 nonce, and keyReference are required",
        });
    }

    if (req.file && encryptedPayload !== undefined) {
      return res
        .status(400)
        .json({ error: "Send either encryptedPayload or an encrypted file, not both" });
    }

    if (
      (!req.file && !isBase64(encryptedPayload)) ||
      (req.file && req.file.mimetype !== "application/octet-stream") ||
      (req.file && req.file.size < 16) ||
      (!req.file &&
        Buffer.from(encryptedPayload as string, "base64").length < 16)
    ) {
      return res.status(400).json({
        error:
          "A non-empty AES-GCM ciphertext payload is required; files must be ciphertext uploaded as application/octet-stream",
      });
    }

    const ciphertext = req.file
      ? req.file.buffer
      : Buffer.from(encryptedPayload as string, "base64");
    const storagePath = req.file ? saveEncryptedFile(ciphertext) : null;
    newStoragePath = storagePath;
    const finalMetadata = {
      encryption,
      ...(req.file
        ? { fileInfo: { size: req.file.size } }
        : { encryptedPayload }),
    };

    const record = await prisma.record.create({
      data: {
        patientId,
        recordType,
        dataHash: hashData(ciphertext),
        storagePath,
        metadata: finalMetadata,
      },
    });
    keepUploadedFile = !!storagePath;

    // Create audit event
    await prisma.auditEvent.create({
      data: {
        patientId,
        recordId: record.id,
        accessor: authenticatedWallet(req)!,
        action: "create",
        success: true,
        metadata: {
          note: "Record created via API",
          recordType,
          payloadKind: req.file ? "encrypted_file" : "encrypted_json",
        },
      },
    });

    // Send notification
    const accessor = authenticatedWallet(req);
    if (accessor) {
      await notifyRecordCreated(
        patient.wallet,
        recordType,
        accessor,
        record.id
      );
    }

    res.status(201).json(withSafeRecordMetadata(record));
  } catch {
    res.status(500).json({ error: "Internal server error" });
  } finally {
    if (!keepUploadedFile && newStoragePath) deleteFile(newStoragePath);
  }
});

// List records (optionally filter by patientId and recordType)
router.get("/", async (req: Request, res: Response) => {
  try {
    const { patientId, recordType, includeDeleted, limit, offset } = req.query;
    if (!patientId)
      return res.status(400).json({ error: "patientId is required" });

    const requestedType =
      recordType && isValidRecordType(String(recordType))
        ? String(recordType)
        : undefined;
    if (
      !(await canAccessRecord(req, String(patientId), requestedType || "all"))
    ) {
      return res
        .status(403)
        .json({ error: "You do not have access to this patient's records" });
    }

    const where: any = {};
    if (patientId) where.patientId = String(patientId);
    if (requestedType) where.recordType = requestedType;

    const take = limit ? parseInt(String(limit)) : 100;
    const skip = offset ? parseInt(String(offset)) : 0;

    let records = await prisma.record.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take,
      skip,
      include: {
        patient: {
          select: {
            id: true,
            name: true,
            wallet: true,
          },
        },
      },
    });

    const wallet = authenticatedWallet(req);
    const patient = await prisma.patient.findUnique({
      where: { id: String(patientId) },
      select: { wallet: true },
    });
    if (wallet !== patient?.wallet) {
      const grant = await prisma.accessGrantOffchain.findFirst({
        where: {
          patientId: String(patientId),
          provider: wallet || "",
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
      });
      const allowedTypes =
        grant?.allowedTypes
          ?.split(",")
          .map((type) => type.trim())
          .filter(Boolean) || [];
      records = records.filter(
        (record) =>
          allowedTypes.includes("all") ||
          allowedTypes.includes(record.recordType)
      );
    }

    if (!includeDeleted || includeDeleted === "false") {
      records = records.filter((r) => {
        if (!r.metadata) return true;
        try {
          const m: any = r.metadata as any;
          return !m.deleted;
        } catch (_) {
          return true;
        }
      });
    }

    res.json({
      records: records.map(withSafeRecordMetadata),
      pagination: {
        limit: take,
        offset: skip,
        total: records.length,
      },
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Return opaque ciphertext; decryption is a client responsibility.
router.get("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { includeFile } = req.query;

    const record = await prisma.record.findUnique({
      where: { id },
      include: {
        patient: {
          select: {
            id: true,
            name: true,
            wallet: true,
            dob: true,
          },
        },
      },
    });

    if (!record) return res.status(404).json({ error: "Record not found" });

    if (
      !(await canAccessRecord(
        req,
        record.patientId,
        record.recordType,
        record.id
      ))
    ) {
      return res
        .status(403)
        .json({ error: "You do not have access to this record" });
    }

    // Log view audit event
    await prisma.auditEvent.create({
      data: {
        patientId: record.patientId,
        recordId: record.id,
        accessor: authenticatedWallet(req)!,
        action: "view",
        success: true,
        metadata: { note: "Record viewed via API" },
      },
    });

    // Send notification if accessed by someone other than system
    if (
      authenticatedWallet(req) &&
      authenticatedWallet(req) !== record.patient.wallet
    ) {
      await notifyRecordAccessed(
        record.patient.wallet,
        authenticatedWallet(req)!,
        record.recordType,
        record.id
      );
    }

    const metadata = record.metadata as any;

    // Include file data if requested
    let fileData = null;
    if (
      includeFile === "true" &&
      record.storagePath &&
      getEncryptionMetadata(metadata?.encryption) &&
      fileExists(record.storagePath)
    ) {
      const fileBuffer = readFile(record.storagePath);
      fileData = {
        ...getFileMetadata(record.storagePath),
        data: fileBuffer.toString("base64"),
      };
    }

    res.json({
      ...withSafeRecordMetadata(record),
      fileData,
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Replace a record payload with client-supplied ciphertext.
router.patch(
  "/:id",
  uploadRecordFile,
  async (req: Request, res: Response) => {
    let keepUploadedFile = false;
    let newStoragePath: string | null = null;
    try {
      const { id } = req.params;
      const body = req.body || {};
      const { encryptedPayload } = body;

      if (
        hasUnsupportedRecordFields(body, [
          "algorithm",
          "nonce",
          "keyReference",
          "encryptedPayload",
        ])
      ) {
        return res.status(400).json({
          error:
            "Only algorithm, nonce, keyReference, and encryptedPayload are accepted; plaintext fields and arbitrary metadata are rejected.",
        });
      }

      const encryption = getEncryptionMetadata(body);
      if (!encryption) {
        return res.status(400).json({
          error:
            "algorithm AES-256-GCM, a 12-byte base64 nonce, and keyReference are required",
        });
      }

      if (req.file && encryptedPayload !== undefined) {
        return res
          .status(400)
          .json({ error: "Send either encryptedPayload or an encrypted file, not both" });
      }

      if (
        (!req.file && !isBase64(encryptedPayload)) ||
        (req.file && req.file.mimetype !== "application/octet-stream") ||
        (req.file && req.file.size < 16) ||
        (!req.file &&
          Buffer.from(encryptedPayload as string, "base64").length < 16)
      ) {
        return res.status(400).json({
          error:
            "A non-empty AES-GCM ciphertext payload is required; files must be ciphertext uploaded as application/octet-stream",
        });
      }

      const existing = await prisma.record.findUnique({ where: { id } });
      if (!existing) return res.status(404).json({ error: "Record not found" });
      if (!(await isPatientOwner(req, existing.patientId))) {
        return res
          .status(403)
          .json({ error: "Only the patient owner can update records" });
      }

      const ciphertext = req.file
        ? req.file.buffer
        : Buffer.from(encryptedPayload as string, "base64");
      const storagePath = req.file ? saveEncryptedFile(ciphertext) : null;
      newStoragePath = storagePath;
      const updatedMetadata = {
        ...safeRecordMetadata(existing.metadata),
        encryption,
        ...(req.file
          ? { fileInfo: { size: req.file.size } }
          : { encryptedPayload }),
      };

      const updated = await prisma.record.update({
        where: { id },
        data: {
          dataHash: hashData(ciphertext),
          storagePath,
          metadata: updatedMetadata,
        },
      });
      keepUploadedFile = !!storagePath;

      if (
        existing.storagePath &&
        existing.storagePath !== storagePath &&
        fileExists(existing.storagePath)
      ) {
        deleteFile(existing.storagePath);
      }

      await prisma.auditEvent.create({
        data: {
          patientId: updated.patientId,
          recordId: updated.id,
          accessor: authenticatedWallet(req)!,
          action: "update",
          success: true,
          metadata: {
            note: "Record updated via API",
            payloadKind: req.file ? "encrypted_file" : "encrypted_json",
          },
        },
      });

      res.json(withSafeRecordMetadata(updated));
    } catch {
      res.status(500).json({ error: "Internal server error" });
    } finally {
      if (!keepUploadedFile && newStoragePath) deleteFile(newStoragePath);
    }
  }
);

// Soft-delete a record by adding metadata.deleted = true
router.delete("/:id", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { hardDelete } = req.body || {};

    const existing = await prisma.record.findUnique({ where: { id } });
    if (!existing) return res.status(404).json({ error: "Record not found" });
    if (!(await isPatientOwner(req, existing.patientId))) {
      return res
        .status(403)
        .json({ error: "Only the patient owner can delete records" });
    }

    if (hardDelete === true) {
      // Hard delete - remove file and database record
      if (existing.storagePath && fileExists(existing.storagePath)) {
        deleteFile(existing.storagePath);
      }

      await prisma.record.delete({ where: { id } });

      await prisma.auditEvent.create({
        data: {
          patientId: existing.patientId,
          recordId: existing.id,
          accessor: authenticatedWallet(req)!,
          action: "delete",
          success: true,
          metadata: { note: "Record hard-deleted via API" },
        },
      });

      return res.json({ ok: true, deleted: "hard" });
    }

    // Soft delete - just mark as deleted
    const newMetadata = {
      ...safeRecordMetadata(existing.metadata),
      deleted: true,
      deletedAt: new Date().toISOString(),
    };

    const updated = await prisma.record.update({
      where: { id },
      data: { metadata: newMetadata },
    });

    await prisma.auditEvent.create({
      data: {
        patientId: updated.patientId,
        recordId: updated.id,
        accessor: authenticatedWallet(req)!,
        action: "delete",
        success: true,
        metadata: { note: "Record soft-deleted via API" },
      },
    });

    res.json({ ok: true, deleted: "soft" });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Download file for a record
router.get("/:id/download", async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const record = await prisma.record.findUnique({ where: { id } });
    if (!record) return res.status(404).json({ error: "Record not found" });

    if (
      !(await canAccessRecord(
        req,
        record.patientId,
        record.recordType,
        record.id
      ))
    ) {
      return res
        .status(403)
        .json({ error: "You do not have access to this record" });
    }

    if (!record.storagePath) {
      return res.status(404).json({ error: "No file attached to this record" });
    }

    if (!getEncryptionMetadata((record.metadata as any)?.encryption)) {
      return res.status(404).json({ error: "Encrypted file not found" });
    }

    if (!fileExists(record.storagePath)) {
      return res.status(404).json({ error: "File not found on server" });
    }

    // Log download audit event
    await prisma.auditEvent.create({
      data: {
        patientId: record.patientId,
        recordId: record.id,
        accessor: authenticatedWallet(req)!,
        action: "download",
        success: true,
        metadata: { note: "File downloaded via API" },
      },
    });

    const filePath = getFilePath(record.storagePath);
    res.download(filePath, "encrypted-record.bin");
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

// Get records by type
router.get("/type/:recordType", async (req: Request, res: Response) => {
  try {
    const { recordType } = req.params;
    const { patientId, limit, offset } = req.query;

    if (!isValidRecordType(recordType)) {
      return res.status(400).json({
        error: `Invalid recordType. Must be one of: ${RECORD_TYPES.join(", ")}`,
      });
    }

    const where: any = { recordType };
    if (patientId) where.patientId = String(patientId);

    if (
      !patientId ||
      !(await canAccessRecord(req, String(patientId), recordType))
    ) {
      return res
        .status(403)
        .json({ error: "You do not have access to these records" });
    }

    const take = limit ? parseInt(String(limit)) : 100;
    const skip = offset ? parseInt(String(offset)) : 0;

    const records = await prisma.record.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take,
      skip,
      include: {
        patient: {
          select: {
            id: true,
            name: true,
            wallet: true,
          },
        },
      },
    });

    // Filter out soft-deleted records
    const activeRecords = records.filter((r) => {
      const m: any = r.metadata as any;
      return !m?.deleted;
    });

    const wallet = authenticatedWallet(req);
    const patient = await prisma.patient.findUnique({
      where: { id: String(patientId) },
      select: { wallet: true },
    });
    if (wallet !== patient?.wallet) {
      const grant = await prisma.accessGrantOffchain.findFirst({
        where: {
          patientId: String(patientId),
          provider: wallet || "",
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
      });
      const allowedTypes =
        grant?.allowedTypes
          ?.split(",")
          .map((type) => type.trim())
          .filter(Boolean) || [];
      if (!allowedTypes.includes("all") && !allowedTypes.includes(recordType)) {
        return res
          .status(403)
          .json({ error: "You do not have access to this record type" });
      }
    }

    res.json({
      recordType,
      records: activeRecords.map(withSafeRecordMetadata),
      pagination: {
        limit: take,
        offset: skip,
        total: activeRecords.length,
      },
    });
  } catch {
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;

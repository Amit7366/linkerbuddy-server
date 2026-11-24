import multer from "multer";
import type { Role } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";
import { hasPermission } from "@/lib/permissions.js";
import { fileStorage } from "@/lib/storage.js";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";
import { assertParent, type NoteEntityType } from "./notes.js";
import type { AccessScope } from "./crm.records.js";

const MAX_BYTES = 10 * 1024 * 1024;

const KINDS = {
  pdf: { mime: "application/pdf", extensions: ["pdf"] },
  png: { mime: "image/png", extensions: ["png"] },
  jpeg: { mime: "image/jpeg", extensions: ["jpg", "jpeg"] },
  webp: { mime: "image/webp", extensions: ["webp"] },
} as const;

type FileKind = keyof typeof KINDS;

export type FileEntityType = NoteEntityType | "Expense";

const BLOCKED_EXTENSIONS = new Set(["svg", "html", "htm", "xhtml"]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fileSize: MAX_BYTES - 1, fields: 8, fieldSize: 8 * 1024 },
}).single("file");

export function receiveCrmFile(req: Request, res: Response, next: NextFunction) {
  upload(req, res, (error: unknown) => {
    if (!error) {
      next();
      return;
    }
    if (error instanceof multer.MulterError && (error.code === "LIMIT_FILE_SIZE" || error.code === "LIMIT_FILE_COUNT")) {
      next(new AppError("File must be under 10 MB", 400, "VALIDATION_ERROR"));
      return;
    }
    next(error instanceof AppError ? error : new AppError("Choose a PDF, PNG, JPEG, or WEBP file", 400, "VALIDATION_ERROR"));
  });
}

function extensionOf(filename: string) {
  const leaf = filename.split(/[/\\]/).pop() ?? "";
  const dot = leaf.lastIndexOf(".");
  if (dot <= 0) return "";
  return leaf.slice(dot + 1).toLowerCase();
}

function sniff(body: Buffer): FileKind | null {
  if (body.length >= 5 && body.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (
    body.length >= 8 &&
    body[0] === 0x89 &&
    body[1] === 0x50 &&
    body[2] === 0x4e &&
    body[3] === 0x47 &&
    body[4] === 0x0d &&
    body[5] === 0x0a &&
    body[6] === 0x1a &&
    body[7] === 0x0a
  ) {
    return "png";
  }
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return "jpeg";
  if (
    body.length >= 12 &&
    body.subarray(0, 4).toString("ascii") === "RIFF" &&
    body.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  return null;
}

function looksLikeMarkup(body: Buffer) {
  const head = body.subarray(0, 256).toString("utf8").replace(/^\uFEFF/, "").trim().toLowerCase();
  return head.startsWith("<!doctype html") || head.startsWith("<html") || head.startsWith("<svg") || head.startsWith("<?xml");
}

export function safeDownloadName(filename: string, extension: string) {
  const leaf = filename.split(/[/\\]/).pop() ?? "";
  const cleaned = leaf.replace(/[\u0000-\u001f\u007f"]/g, "").trim().slice(0, 180);
  if (!cleaned || cleaned === "." || cleaned === "..") return `file.${extension}`;
  return cleaned;
}

export function contentDisposition(filename: string) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function inspectUpload(filename: string, body: Buffer) {
  if (body.length === 0) throw new AppError("Choose a file", 400, "VALIDATION_ERROR");
  if (body.length >= MAX_BYTES) throw new AppError("File must be under 10 MB", 400, "VALIDATION_ERROR");
  const extension = extensionOf(filename);
  if (BLOCKED_EXTENSIONS.has(extension) || looksLikeMarkup(body)) {
    throw new AppError("SVG and HTML files are not allowed", 400, "VALIDATION_ERROR");
  }
  const kind = sniff(body);
  const allowed = kind ? (KINDS[kind].extensions as readonly string[]).includes(extension) : false;
  if (!kind || !allowed) {
    throw new AppError("Only PDF, PNG, JPEG, and WEBP files are allowed", 400, "VALIDATION_ERROR");
  }
  const storedExtension = extension === "jpeg" ? "jpg" : extension;
  return {
    extension: storedExtension,
    mime: KINDS[kind].mime,
    filename: safeDownloadName(filename, storedExtension),
  };
}

function isFileEntityType(value: string): value is FileEntityType {
  return (
    value === "Lead" ||
    value === "Contact" ||
    value === "Company" ||
    value === "Quote" ||
    value === "Order" ||
    value === "Expense"
  );
}

async function assertFileParent(
  entityType: FileEntityType,
  entityId: string,
  opts: { access?: AccessScope; role: Role; write?: boolean },
) {
  if (entityType === "Expense") {
    const need = opts.write ? "finance:write" : "finance:read";
    if (!hasPermission(opts.role, need)) {
      throw new AppError("Insufficient permissions", 403, "FORBIDDEN");
    }
    const expense = await prisma.expense.findFirst({
      where: { id: entityId, deletedAt: null },
      select: { id: true },
    });
    if (!expense) throw new AppError("Expense not found", 404, "NOT_FOUND");
    return;
  }
  await assertParent(entityType, entityId, opts.access);
}

function present(row: {
  id: string;
  entityType: string;
  entityId: string;
  filename: string;
  mime: string;
  sizeBytes: number;
  createdAt: Date;
}) {
  return {
    id: row.id,
    entityType: row.entityType,
    entityId: row.entityId,
    filename: row.filename,
    mime: row.mime,
    sizeBytes: row.sizeBytes,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function saveCrmFile(
  input: { filename: string; body: Buffer; entityType: FileEntityType; entityId: string; uploadedById: string },
  opts: { access?: AccessScope; role: Role },
) {
  await assertFileParent(input.entityType, input.entityId, { ...opts, write: true });
  const inspected = inspectUpload(input.filename, input.body);
  const stored = await fileStorage.put(input.body, inspected.extension);
  try {
    const row = await prisma.attachment.create({
      data: {
        entityType: input.entityType,
        entityId: input.entityId,
        filename: inspected.filename,
        mime: inspected.mime,
        sizeBytes: input.body.length,
        storageKey: stored.storageKey,
        uploadedById: input.uploadedById,
      },
    });
    return present(row);
  } catch (error) {
    await fileStorage.remove(stored.storageKey).catch(() => undefined);
    throw error;
  }
}

export async function listCrmFiles(
  query: { entityType: FileEntityType; entityId: string },
  opts: { access?: AccessScope; role: Role },
) {
  await assertFileParent(query.entityType, query.entityId, opts);
  const rows = await prisma.attachment.findMany({
    where: { entityType: query.entityType, entityId: query.entityId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 50,
    select: {
      id: true,
      entityType: true,
      entityId: true,
      filename: true,
      mime: true,
      sizeBytes: true,
      createdAt: true,
    },
  });
  return { files: rows.map(present) };
}

export async function openCrmFile(id: string, opts: { access?: AccessScope; role: Role }) {
  const row = await prisma.attachment.findUnique({ where: { id } });
  if (!row || !isFileEntityType(row.entityType)) throw new AppError("File not found", 404, "NOT_FOUND");
  await assertFileParent(row.entityType, row.entityId, opts);
  const opened = await fileStorage.open(row.storageKey);
  return {
    filename: row.filename,
    mime: row.mime,
    size: opened.size,
    stream: opened.stream,
  };
}

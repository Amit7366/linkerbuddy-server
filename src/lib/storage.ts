import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { env } from "@/config/env.js";
import { AppError } from "@/utils/appError.js";

export interface StoredObject {
  storageKey: string;
}

export interface OpenedObject {
  stream: ReturnType<typeof createReadStream>;
  size: number;
}

/** Disk today. An object-storage implementation can replace this without changing callers. */
export interface FileStorage {
  put(body: Buffer, extension: string): Promise<StoredObject>;
  open(storageKey: string): Promise<OpenedObject>;
  remove(storageKey: string): Promise<void>;
}

export function fileStorageDir() {
  const configured = env.FILE_STORAGE_DIR.trim();
  return path.resolve(configured || path.join(process.cwd(), "data", "uploads"));
}

function unsafeKey(storageKey: string) {
  if (!storageKey || storageKey.includes("\0")) return true;
  if (storageKey.startsWith("/") || storageKey.startsWith("\\") || /^[a-zA-Z]:/.test(storageKey)) return true;
  return storageKey.split(/[\\/]/).some((part) => part === "" || part === "." || part === "..");
}

export function resolveStoragePath(root: string, storageKey: string) {
  if (unsafeKey(storageKey)) throw new AppError("Invalid file", 400, "VALIDATION_ERROR");
  const rootResolved = path.resolve(root);
  const full = path.resolve(rootResolved, storageKey);
  if (full !== rootResolved && !full.startsWith(`${rootResolved}${path.sep}`)) {
    throw new AppError("Invalid file", 400, "VALIDATION_ERROR");
  }
  return full;
}

export function localFileStorage(root = fileStorageDir()): FileStorage {
  return {
    async put(body, extension) {
      if (!/^[a-z0-9]+$/.test(extension)) throw new AppError("Invalid file", 400, "VALIDATION_ERROR");
      const storageKey = `f/${randomBytes(16).toString("hex")}.${extension}`;
      const full = resolveStoragePath(root, storageKey);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, body, { flag: "wx" });
      return { storageKey };
    },
    async open(storageKey) {
      const full = resolveStoragePath(root, storageKey);
      let real: string;
      try {
        real = await realpath(full);
      } catch {
        throw new AppError("File not found", 404, "NOT_FOUND");
      }
      const rootReal = await realpath(root).catch(() => path.resolve(root));
      if (real !== rootReal && !real.startsWith(`${rootReal}${path.sep}`)) {
        throw new AppError("Invalid file", 400, "VALIDATION_ERROR");
      }
      const info = await stat(real);
      if (!info.isFile()) throw new AppError("File not found", 404, "NOT_FOUND");
      return { stream: createReadStream(real), size: info.size };
    },
    async remove(storageKey) {
      await rm(resolveStoragePath(root, storageKey), { force: true });
    },
  };
}

export const fileStorage = localFileStorage();

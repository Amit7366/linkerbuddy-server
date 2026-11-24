import type { NextFunction, Request, Response } from "express";
import { env } from "@/config/env.js";
import { safeEqualSecret } from "@/lib/password.js";
import { AppError } from "@/utils/appError.js";

export const INTERNAL_JOB_SECRET_HEADER = "x-internal-job-secret";

/** Require the shared cron secret. Not a user JWT. */
export function authorizeInternalJob(req: Request, _res: Response, next: NextFunction): void {
  try {
    const expected = env.INTERNAL_JOB_SECRET.trim();
    if (!expected) {
      throw new AppError("Internal job secret is not configured", 503, "JOB_SECRET_NOT_CONFIGURED");
    }
    const provided = req.header(INTERNAL_JOB_SECRET_HEADER)?.trim() ?? "";
    if (!provided || !safeEqualSecret(provided, expected)) {
      throw new AppError("Unauthorized", 401, "UNAUTHORIZED");
    }
    next();
  } catch (error) {
    next(error);
  }
}

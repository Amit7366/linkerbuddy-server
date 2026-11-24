import type { Request, Response } from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/config/env.js", () => ({
  env: { INTERNAL_JOB_SECRET: "test-internal-job-secret-32chars!!" },
}));

import { AppError } from "@/utils/appError.js";
import { authorizeInternalJob, INTERNAL_JOB_SECRET_HEADER } from "./internal-auth.js";

function run(header?: string) {
  const req = {
    header: (name: string) => (name === INTERNAL_JOB_SECRET_HEADER ? header : undefined),
  } as unknown as Request;
  const res = {} as Response;
  return new Promise<unknown>((resolve) => {
    authorizeInternalJob(req, res, (error?: unknown) => resolve(error));
  });
}

describe("authorizeInternalJob", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("accepts the configured secret header", async () => {
    await expect(run("test-internal-job-secret-32chars!!")).resolves.toBeUndefined();
  });

  it("rejects a missing or wrong secret", async () => {
    const missing = await run(undefined);
    expect(missing).toBeInstanceOf(AppError);
    expect((missing as AppError).statusCode).toBe(401);

    const wrong = await run("nope");
    expect(wrong).toBeInstanceOf(AppError);
    expect((wrong as AppError).code).toBe("UNAUTHORIZED");
  });
});

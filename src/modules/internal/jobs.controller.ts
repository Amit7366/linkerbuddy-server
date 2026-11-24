import type { NextFunction, Request, Response } from "express";
import { successResponse } from "@/utils/apiResponse.js";
import { runDailyJob } from "./daily-job.js";

export const jobsController = {
  async daily(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await runDailyJob();
      res.status(200).json(successResponse(result));
    } catch (error) {
      next(error);
    }
  },
};

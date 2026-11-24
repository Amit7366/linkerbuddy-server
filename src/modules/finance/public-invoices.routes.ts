import { Router } from "express";
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import { publicInvoiceRateLimiter } from "@/middleware/rateLimiter.js";
import { validate } from "@/middleware/validate.js";
import { successResponse } from "@/utils/apiResponse.js";
import { getPublicInvoice, markPublicInvoiceViewed } from "./public-invoices.js";

const tokenParam = z.object({
  token: z.string().min(1).max(128),
});

const router = Router();

router.get(
  "/:token",
  publicInvoiceRateLimiter,
  validate(tokenParam, "params"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const invoice = await getPublicInvoice(req.params.token as string);
      res.json(successResponse(invoice));
    } catch (error) {
      next(error);
    }
  },
);

router.post(
  "/:token/viewed",
  publicInvoiceRateLimiter,
  validate(tokenParam, "params"),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const invoice = await markPublicInvoiceViewed(req.params.token as string);
      res.json(successResponse(invoice));
    } catch (error) {
      next(error);
    }
  },
);

export { router as publicInvoiceRouter };

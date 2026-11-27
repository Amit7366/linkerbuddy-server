import { Router } from "express";
import { authRouter } from "@/modules/auth/index.js";
import { usersRouter } from "@/modules/users/index.js";
import { healthRouter } from "@/modules/health/index.js";
import { leadsRouter } from "@/modules/leads/index.js";
import { callsRouter } from "@/modules/calls/index.js";
import { marketplaceRouter } from "@/modules/marketplace/index.js";
import { ordersRouter } from "@/modules/orders/index.js";
import { promosRouter } from "@/modules/promos/index.js";
import { reviewsRouter } from "@/modules/reviews/index.js";
import { ctaRequestsRouter } from "@/modules/cta-requests/index.js";
import { dashboardRouter } from "@/modules/dashboard/index.js";
import { crmRouter } from "@/modules/crm/index.js";
import { financeRouter } from "@/modules/finance/index.js";
import { publicInvoiceRouter } from "@/modules/finance/public-invoices.routes.js";
import { unsubscribeRouter } from "@/modules/crm/unsubscribe.js";
import { internalJobsRouter } from "@/modules/internal/index.js";

const router = Router();

router.use("/health", healthRouter);
router.use("/auth", authRouter);
router.use("/users", usersRouter);
router.use("/leads", leadsRouter);
router.use("/calls", callsRouter);
router.use("/marketplace", marketplaceRouter);
router.use("/orders", ordersRouter);
router.use("/promos", promosRouter);
router.use("/reviews", reviewsRouter);
router.use("/cta-requests", ctaRequestsRouter);
router.use("/dashboard", dashboardRouter);
router.use("/crm", crmRouter);
router.use("/finance", financeRouter);
router.use("/public/invoices", publicInvoiceRouter);
// F-061: unsubscribe links in campaign mail. Public; the token in the link is the only key.
router.use("/public/unsubscribe", unsubscribeRouter);
router.use("/internal/jobs", internalJobsRouter);

export { router as apiRouter };

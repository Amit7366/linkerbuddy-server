import { Router } from "express";
import { Role } from "@prisma/client";
import { authenticate } from "@/middleware/authenticate.js";
import { authorizeRoles } from "@/middleware/authorize.js";
import { validate } from "@/middleware/validate.js";
import { crmController } from "./crm.controller.js";
import {
  createLeadSchema,
  createQuoteSchema,
  createTaskSchema,
  inventoryQuerySchema,
  listCrmOrdersQuerySchema,
  listLeadsQuerySchema,
  listQuotesQuerySchema,
  listTasksQuerySchema,
  taskIdParamSchema,
  updateCrmOrderSchema,
  updateLeadSchema,
  updateTaskSchema,
} from "./crm.validation.js";
import { z } from "zod";

const idParam = z.object({ id: z.string().min(1) });
const router = Router();

router.use(authenticate, authorizeRoles(Role.SUPER_ADMIN));

router.get("/overview", crmController.getOverview);
router.get("/team", crmController.team);
router.get("/reports", crmController.reports);
router.get("/settings", crmController.settings);

router.get("/leads", validate(listLeadsQuerySchema, "query"), crmController.listLeads);
router.post("/leads", validate(createLeadSchema), crmController.createLead);
router.get("/leads/:id", validate(idParam, "params"), crmController.getLead);
router.patch("/leads/:id", validate(idParam, "params"), validate(updateLeadSchema), crmController.updateLead);

router.get("/tasks", validate(listTasksQuerySchema, "query"), crmController.listTasks);
router.post("/tasks", validate(createTaskSchema), crmController.createTask);
router.patch("/tasks/:id", validate(taskIdParamSchema, "params"), validate(updateTaskSchema), crmController.updateTask);

router.get("/quotes", validate(listQuotesQuerySchema, "query"), crmController.listQuotes);
router.post("/quotes", validate(createQuoteSchema), crmController.createQuote);
router.get("/quotes/:id", validate(idParam, "params"), crmController.getQuote);
router.post("/quotes/:id/send", validate(idParam, "params"), crmController.sendQuote);
router.post("/quotes/:id/accept", validate(idParam, "params"), crmController.acceptQuote);
router.post("/quotes/:id/convert", validate(idParam, "params"), crmController.convertQuote);

router.get("/inventory", validate(inventoryQuerySchema, "query"), crmController.inventory);

router.get("/orders", validate(listCrmOrdersQuerySchema, "query"), crmController.listOrders);
router.get("/orders/:id", validate(idParam, "params"), crmController.getOrder);
router.patch("/orders/:id", validate(idParam, "params"), validate(updateCrmOrderSchema), crmController.updateOrder);
router.post("/orders/:id/advance", validate(idParam, "params"), crmController.advanceOrder);

export { router as crmRouter };

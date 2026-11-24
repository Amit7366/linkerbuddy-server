import { Router } from "express";
import { authenticate } from "@/middleware/authenticate.js";
import { authorizePermission, authorizeRoles } from "@/middleware/authorize.js";
import { validate } from "@/middleware/validate.js";
import { crmController } from "./crm.controller.js";
import { receiveCrmFile } from "./files.js";
import {
  createContactSchema,
  createCompanySchema,
  convertLeadSchema,
  createLeadSchema,
  importLeadsSchema,
  createQuoteSchema,
  createTaskSchema,
  createTeamSchema,
  inventoryQuerySchema,
  listAuditQuerySchema,
  listCompaniesQuerySchema,
  listContactsQuerySchema,
  listCrmOrdersQuerySchema,
  leadDuplicatesQuerySchema,
  listTagsQuerySchema,
  createTagSchema,
  renameTagSchema,
  assignTagSchema,
  listLeadsQuerySchema,
  listNotesQuerySchema,
  createNoteSchema,
  uploadFileFieldsSchema,
  listFilesQuerySchema,
  listCustomFieldsQuerySchema,
  createCustomFieldSchema,
  updateCustomFieldSchema,
  listQuotesQuerySchema,
  listTasksQuerySchema,
  calendarQuerySchema,
  taskIdParamSchema,
  teamMemberSchema,
  updateCompanySchema,
  updateContactSchema,
  updateCompanySettingsSchema,
  updateAssignmentSchema,
  updateCrmOrderSchema,
  updateLeadSchema,
  updateTaskSchema,
} from "./crm.validation.js";
import { z } from "zod";

const idParam = z.object({ id: z.string().min(1) });
const router = Router();
const permit = authorizePermission;

router.use(authenticate);

router.get("/overview", permit("crm:access"), crmController.getOverview);
router.get("/team", permit("crm:access"), crmController.team);
router.get("/reports", permit("crm:access"), crmController.reports);
router.get("/settings", permit("settings:admin"), crmController.settings);
router.get("/settings/company", permit("crm:access"), crmController.getCompanySettings);
router.patch(
  "/settings/company",
  permit("settings:admin"),
  validate(updateCompanySettingsSchema),
  crmController.updateCompanySettings,
);
router.get("/settings/assignment", authorizeRoles("SUPER_ADMIN"), crmController.getAssignment);
router.put(
  "/settings/assignment",
  authorizeRoles("SUPER_ADMIN"),
  validate(updateAssignmentSchema),
  crmController.updateAssignment,
);
router.get(
  "/custom-fields",
  permit("leads:read"),
  validate(listCustomFieldsQuerySchema, "query"),
  crmController.listCustomFields,
);
router.post(
  "/custom-fields",
  authorizeRoles("SUPER_ADMIN"),
  validate(createCustomFieldSchema),
  crmController.createCustomField,
);
router.patch(
  "/custom-fields/:id",
  authorizeRoles("SUPER_ADMIN"),
  validate(idParam, "params"),
  validate(updateCustomFieldSchema),
  crmController.updateCustomField,
);
router.delete(
  "/custom-fields/:id",
  authorizeRoles("SUPER_ADMIN"),
  validate(idParam, "params"),
  crmController.deleteCustomField,
);
router.get("/audit", permit("settings:admin"), validate(listAuditQuerySchema, "query"), crmController.listAudit);
router.get("/teams", permit("settings:admin"), crmController.listTeams);
router.post("/teams", permit("settings:admin"), validate(createTeamSchema), crmController.createTeam);
router.post(
  "/teams/:id/members",
  permit("settings:admin"),
  validate(idParam, "params"),
  validate(teamMemberSchema),
  crmController.addTeamMember,
);
router.delete(
  "/teams/:id/members",
  permit("settings:admin"),
  validate(idParam, "params"),
  validate(teamMemberSchema),
  crmController.removeTeamMember,
);

router.get("/companies", permit("companies:read"), validate(listCompaniesQuerySchema, "query"), crmController.listCompanies);
router.post("/companies", permit("companies:write"), validate(createCompanySchema), crmController.createCompany);
router.get("/companies/:id", permit("companies:read"), validate(idParam, "params"), crmController.getCompany);
router.patch(
  "/companies/:id",
  permit("companies:write"),
  validate(idParam, "params"),
  validate(updateCompanySchema),
  crmController.updateCompany,
);
router.delete(
  "/companies/:id",
  permit("companies:write"),
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  validate(idParam, "params"),
  crmController.trashCompany,
);
router.post(
  "/companies/:id/restore",
  permit("companies:write"),
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  validate(idParam, "params"),
  crmController.restoreCompany,
);

router.get("/contacts", permit("contacts:read"), validate(listContactsQuerySchema, "query"), crmController.listContacts);
router.post("/contacts", permit("contacts:write"), validate(createContactSchema), crmController.createContact);
router.get("/contacts/:id", permit("contacts:read"), validate(idParam, "params"), crmController.getContact);
router.patch(
  "/contacts/:id",
  permit("contacts:write"),
  validate(idParam, "params"),
  validate(updateContactSchema),
  crmController.updateContact,
);
router.delete(
  "/contacts/:id",
  permit("contacts:write"),
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  validate(idParam, "params"),
  crmController.trashContact,
);
router.post(
  "/contacts/:id/restore",
  permit("contacts:write"),
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  validate(idParam, "params"),
  crmController.restoreContact,
);

router.get("/notes", permit("crm:access"), validate(listNotesQuerySchema, "query"), crmController.listNotes);
router.post("/notes", permit("crm:access"), validate(createNoteSchema), crmController.createNote);
router.delete(
  "/notes/:id",
  permit("crm:access"),
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  validate(idParam, "params"),
  crmController.trashNote,
);
router.post(
  "/notes/:id/restore",
  permit("crm:access"),
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  validate(idParam, "params"),
  crmController.restoreNote,
);

router.get("/files", permit("crm:access"), validate(listFilesQuerySchema, "query"), crmController.listFiles);
router.post(
  "/files",
  permit("crm:access"),
  receiveCrmFile,
  validate(uploadFileFieldsSchema),
  crmController.uploadFile,
);
router.get("/files/:id", permit("crm:access"), validate(idParam, "params"), crmController.downloadFile);

router.get("/tags", permit("leads:read"), validate(listTagsQuerySchema, "query"), crmController.listTags);
router.post("/tags", permit("crm:access"), validate(createTagSchema), crmController.createTag);
router.patch(
  "/tags/:id",
  permit("crm:access"),
  validate(idParam, "params"),
  validate(renameTagSchema),
  crmController.renameTag,
);
router.post("/tags/assign", permit("crm:access"), validate(assignTagSchema), crmController.assignTag);

router.get("/leads", permit("leads:read"), validate(listLeadsQuerySchema, "query"), crmController.listLeads);
router.get(
  "/leads/duplicates",
  permit("leads:read"),
  validate(leadDuplicatesQuerySchema, "query"),
  crmController.leadDuplicates,
);
router.post(
  "/leads/import",
  permit("leads:write"),
  authorizeRoles("ADMIN", "SUPER_ADMIN"),
  validate(importLeadsSchema),
  crmController.importLeads,
);
router.post("/leads", permit("leads:write"), validate(createLeadSchema), crmController.createLead);
router.get("/leads/:id", permit("leads:read"), validate(idParam, "params"), crmController.getLead);
router.patch(
  "/leads/:id",
  permit("leads:write"),
  validate(idParam, "params"),
  validate(updateLeadSchema),
  crmController.updateLead,
);
router.post(
  "/leads/:id/convert",
  permit("leads:write"),
  validate(idParam, "params"),
  validate(convertLeadSchema),
  crmController.convertLead,
);

router.get("/calendar", permit("crm:access"), validate(calendarQuerySchema, "query"), crmController.getCalendar);

router.get("/tasks", permit("tasks:read"), validate(listTasksQuerySchema, "query"), crmController.listTasks);
router.get("/tasks/:id", permit("tasks:read"), validate(taskIdParamSchema, "params"), crmController.getTask);
router.post("/tasks", permit("tasks:write"), validate(createTaskSchema), crmController.createTask);
router.patch(
  "/tasks/:id",
  permit("tasks:write"),
  validate(taskIdParamSchema, "params"),
  validate(updateTaskSchema),
  crmController.updateTask,
);
router.delete("/tasks/:id", permit("tasks:write"), validate(taskIdParamSchema, "params"), crmController.archiveTask);
router.post("/tasks/:id/restore", permit("tasks:write"), validate(taskIdParamSchema, "params"), crmController.restoreTask);

router.get("/quotes", permit("quotes:read"), validate(listQuotesQuerySchema, "query"), crmController.listQuotes);
router.post("/quotes", permit("quotes:write"), validate(createQuoteSchema), crmController.createQuote);
router.get("/quotes/:id", permit("quotes:read"), validate(idParam, "params"), crmController.getQuote);
router.post("/quotes/:id/send", permit("quotes:write"), validate(idParam, "params"), crmController.sendQuote);
router.post("/quotes/:id/accept", permit("quotes:write"), validate(idParam, "params"), crmController.acceptQuote);
router.post("/quotes/:id/convert", permit("quotes:write"), validate(idParam, "params"), crmController.convertQuote);

router.get("/inventory", permit("quotes:read"), validate(inventoryQuerySchema, "query"), crmController.inventory);

router.get("/orders", permit("orders:read"), validate(listCrmOrdersQuerySchema, "query"), crmController.listOrders);
router.get("/orders/:id", permit("orders:read"), validate(idParam, "params"), crmController.getOrder);
router.patch(
  "/orders/:id",
  permit("orders:manage"),
  validate(idParam, "params"),
  validate(updateCrmOrderSchema),
  crmController.updateOrder,
);
router.post("/orders/:id/advance", permit("orders:manage"), validate(idParam, "params"), crmController.advanceOrder);

export { router as crmRouter };

import { Router } from "express";
import { authenticate } from "@/middleware/authenticate.js";
import { authorizePermission, authorizeRoles } from "@/middleware/authorize.js";
import { validate } from "@/middleware/validate.js";
import { crmController } from "./crm.controller.js";
import { receiveCrmFile } from "./files.js";
import { createWorkflowSchema, updateWorkflowSchema } from "./workflow-definitions.js";
import { crmSearchQuerySchema } from "./search.js";
import { apiKeyLeadRoute, createApiKeySchema } from "./api-keys.js";
import { createWebhookSchema, updateWebhookSchema } from "./webhooks.js";
import { createArticleSchema, listArticlesQuerySchema, updateArticleSchema } from "./articles.js";
import {
  addMembersSchema,
  createCampaignSchema,
  listMembersQuerySchema,
  listSuppressionsQuerySchema,
  memberParamsSchema,
  suppressionSchema,
  updateCampaignSchema,
} from "./campaigns.js";
import { quotaMonthQuerySchema, setQuotaSchema } from "./quotas.js";
import { exportFiltersFit, exportParamsSchema, exportQuerySchema } from "./export.js";
import { exportRateLimiter } from "@/middleware/rateLimiter.js";
import { createSavedViewSchema, listSavedViewsQuerySchema } from "./saved-views.js";
import { createTicketMessageSchema, createTicketSchema, listTicketsQuerySchema, updateTicketSchema } from "./tickets.js";
import { createSavedReportSchema, runReportSchema, updateSavedReportScheduleSchema } from "./saved-reports.js";
import {
  reportsQuerySchema,
  createContactSchema,
  createCompanySchema,
  convertLeadSchema,
  createLeadSchema,
  importLeadsSchema,
  bulkLeadStageSchema,
  createQuoteSchema,
  createTaskSchema,
  createTeamSchema,
  emailTemplateKeyParam,
  listNotificationsQuerySchema,
  commentParentQuerySchema,
  createCommentSchema,
  updateEmailTemplateSchema,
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

// F-063: `POST /leads` with `Bearer lb_live_…` is handled by the API key route; any other token
// falls through to sign-in and the normal lead create below.
router.post("/leads", apiKeyLeadRoute);

router.use(authenticate);

router.get("/overview", permit("crm:access"), crmController.getOverview);
router.get("/team", permit("crm:access"), crmController.team);
router.get("/search", permit("crm:access"), validate(crmSearchQuerySchema, "query"), crmController.search);
// F-062: monthly quotas. Anyone with quotas:read sees what their scope allows; only super admin sets them.
router.get("/quotas", permit("quotas:read"), validate(quotaMonthQuerySchema, "query"), crmController.listQuotas);
router.get("/quotas/progress", permit("quotas:read"), validate(quotaMonthQuerySchema, "query"), crmController.quotaProgress);
router.post("/quotas", permit("quotas:manage"), validate(setQuotaSchema), crmController.setQuota);
router.delete("/quotas/:id", permit("quotas:manage"), crmController.deleteQuota);
// F-063: API keys, super admin only. The raw key is returned once, by the POST.
router.get("/api-keys", permit("apikeys:manage"), crmController.listApiKeys);
router.post("/api-keys", permit("apikeys:manage"), validate(createApiKeySchema), crmController.issueApiKey);
router.post("/api-keys/:id/revoke", permit("apikeys:manage"), validate(idParam, "params"), crmController.revokeApiKey);
// F-063: outbound webhooks, super admin only. The signing secret is returned once, by the POST.
router.get("/webhooks", permit("webhooks:manage"), crmController.listWebhooks);
router.post("/webhooks", permit("webhooks:manage"), validate(createWebhookSchema), crmController.createWebhook);
router.patch("/webhooks/:id", permit("webhooks:manage"), validate(idParam, "params"), validate(updateWebhookSchema), crmController.updateWebhook);
router.delete("/webhooks/:id", permit("webhooks:manage"), validate(idParam, "params"), crmController.deleteWebhook);
router.get("/webhooks/:id/deliveries", permit("webhooks:manage"), validate(idParam, "params"), crmController.listWebhookDeliveries);
// F-065: CSV export, super admin only. Validated before the limiter so a typo does not spend the budget.
router.get(
  "/export/:entity",
  permit("data:export"),
  validate(exportParamsSchema, "params"),
  validate(exportQuerySchema, "query"),
  exportFiltersFit,
  exportRateLimiter,
  crmController.exportCsv,
);
router.get("/reports", permit("crm:access"), validate(reportsQuerySchema, "query"), crmController.reports);
router.get("/reports/saved", permit("reports:custom"), crmController.listSavedReports);
router.post("/reports/saved", permit("reports:custom"), validate(createSavedReportSchema), crmController.createSavedReport);
router.post("/reports/run", permit("reports:custom"), validate(runReportSchema), crmController.runReport);
router.get("/reports/saved/:id/run", permit("reports:custom"), validate(idParam, "params"), crmController.runSavedReport);
router.delete("/reports/saved/:id", permit("reports:custom"), validate(idParam, "params"), crmController.deleteSavedReport);
// F-061: campaign lists, super admin only. Nothing here sends mail (T-103 does, from the daily job).
router.get("/campaigns", permit("campaigns:manage"), crmController.listCampaigns);
// Unsubscribed addresses. Declared before `/campaigns/:id` so the path is not read as an id.
router.get("/campaigns/unsubscribes", permit("campaigns:manage"), validate(listSuppressionsQuerySchema, "query"), crmController.listSuppressions);
router.post("/campaigns/unsubscribes", permit("campaigns:manage"), validate(suppressionSchema), crmController.addSuppression);
router.delete("/campaigns/unsubscribes/:id", permit("campaigns:manage"), validate(idParam, "params"), crmController.removeSuppression);
router.post("/campaigns", permit("campaigns:manage"), validate(createCampaignSchema), crmController.createCampaign);
router.get("/campaigns/:id", permit("campaigns:manage"), validate(idParam, "params"), crmController.getCampaign);
router.patch("/campaigns/:id", permit("campaigns:manage"), validate(idParam, "params"), validate(updateCampaignSchema), crmController.updateCampaign);
router.delete("/campaigns/:id", permit("campaigns:manage"), validate(idParam, "params"), crmController.deleteCampaign);
// Queues the campaign for the daily job; nothing is emailed by this request.
router.post("/campaigns/:id/send", permit("campaigns:manage"), validate(idParam, "params"), crmController.sendCampaign);
router.get(
  "/campaigns/:id/members",
  permit("campaigns:manage"),
  validate(idParam, "params"),
  validate(listMembersQuerySchema, "query"),
  crmController.listCampaignMembers,
);
router.post("/campaigns/:id/members", permit("campaigns:manage"), validate(idParam, "params"), validate(addMembersSchema), crmController.addCampaignMembers);
router.delete("/campaigns/:id/members/:contactId", permit("campaigns:manage"), validate(memberParamsSchema, "params"), crmController.removeCampaignMember);
// F-064: knowledge base. Everyone in the CRM reads published articles; writers also see drafts.
router.get("/articles", permit("crm:access"), validate(listArticlesQuerySchema, "query"), crmController.listArticles);
router.get("/articles/:id", permit("crm:access"), validate(idParam, "params"), crmController.getArticle);
router.post("/articles", permit("articles:write"), validate(createArticleSchema), crmController.createArticle);
router.patch("/articles/:id", permit("articles:write"), validate(idParam, "params"), validate(updateArticleSchema), crmController.updateArticle);
router.delete("/articles/:id", permit("articles:write"), validate(idParam, "params"), crmController.deleteArticle);
router.get("/tickets", permit("tickets:read"), validate(listTicketsQuerySchema, "query"), crmController.listTickets);
router.post("/tickets", permit("tickets:write"), validate(createTicketSchema), crmController.createTicket);
router.get("/tickets/:id", permit("tickets:read"), validate(idParam, "params"), crmController.getTicket);
router.patch(
  "/tickets/:id",
  permit("tickets:write"),
  validate(idParam, "params"),
  validate(updateTicketSchema),
  crmController.updateTicket,
);
router.post(
  "/tickets/:id/messages",
  permit("tickets:write"),
  validate(idParam, "params"),
  validate(createTicketMessageSchema),
  crmController.addTicketMessage,
);
router.get("/views", permit("crm:access"), validate(listSavedViewsQuerySchema, "query"), crmController.listSavedViews);
router.post("/views", permit("crm:access"), validate(createSavedViewSchema), crmController.saveView);
router.delete("/views/:id", permit("crm:access"), validate(idParam, "params"), crmController.deleteSavedView);
router.patch(
  "/reports/saved/:id/schedule",
  permit("reports:custom"),
  validate(idParam, "params"),
  validate(updateSavedReportScheduleSchema),
  crmController.updateSavedReportSchedule,
);
router.get("/settings", permit("settings:admin"), crmController.settings);
router.get("/settings/company", permit("crm:access"), crmController.getCompanySettings);
router.patch(
  "/settings/company",
  permit("settings:admin"),
  validate(updateCompanySettingsSchema),
  crmController.updateCompanySettings,
);
router.get("/comments", permit("crm:access"), validate(commentParentQuerySchema, "query"), crmController.listComments);
router.get(
  "/comments/mentionable",
  permit("crm:access"),
  validate(commentParentQuerySchema, "query"),
  crmController.listMentionable,
);
router.post("/comments", permit("crm:access"), validate(createCommentSchema), crmController.createComment);
router.get(
  "/notifications",
  permit("crm:access"),
  validate(listNotificationsQuerySchema, "query"),
  crmController.listNotifications,
);
router.post("/notifications/read-all", permit("crm:access"), crmController.markAllNotificationsRead);
router.post(
  "/notifications/:id/read",
  permit("crm:access"),
  validate(idParam, "params"),
  crmController.markNotificationRead,
);
router.get("/workflows", permit("settings:admin"), crmController.listWorkflows);
router.post("/workflows", permit("settings:admin"), validate(createWorkflowSchema), crmController.createWorkflow);
router.patch(
  "/workflows/:id",
  permit("settings:admin"),
  validate(idParam, "params"),
  validate(updateWorkflowSchema),
  crmController.updateWorkflow,
);
router.delete("/workflows/:id", permit("settings:admin"), validate(idParam, "params"), crmController.deleteWorkflow);
router.get("/settings/email-templates", permit("settings:admin"), crmController.listEmailTemplates);
router.put(
  "/settings/email-templates/:key",
  permit("settings:admin"),
  validate(emailTemplateKeyParam, "params"),
  validate(updateEmailTemplateSchema),
  crmController.updateEmailTemplate,
);
router.delete(
  "/settings/email-templates/:key",
  permit("settings:admin"),
  validate(emailTemplateKeyParam, "params"),
  crmController.resetEmailTemplate,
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
router.post("/leads/bulk", permit("leads:write"), validate(bulkLeadStageSchema), crmController.bulkLeadStage);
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

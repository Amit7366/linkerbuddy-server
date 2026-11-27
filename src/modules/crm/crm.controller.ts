import type { Request, Response, NextFunction } from "express";
import { recordScope } from "@/lib/permissions.js";
import { crmReport } from "./crm-reports.js";
import { crmSearch } from "./search.js";
import { issueApiKey, listApiKeys, revokeApiKey } from "./api-keys.js";
import { createArticle, deleteArticle, getArticle, listArticles, updateArticle } from "./articles.js";
import {
  addCampaignMembers,
  addSuppression,
  createCampaign,
  deleteCampaign,
  getCampaign,
  listCampaignMembers,
  listCampaigns,
  listSuppressions,
  removeCampaignMember,
  removeSuppression,
  sendCampaign,
  updateCampaign,
} from "./campaigns.js";
import { createWebhook, deleteWebhook, listWebhookDeliveries, listWebhooks, updateWebhook } from "./webhooks.js";
import { deleteQuota, listQuotas, quotaProgress, setQuota } from "./quotas.js";
import { startExport, type ExportEntity, type ExportQuery } from "./export.js";
import { addTicketMessage, createTicket, getTicket, listTickets, updateTicket } from "./tickets.js";
import { deleteSavedView, listSavedViews, saveView, type ViewModule } from "./saved-views.js";
import {
  createSavedReport,
  deleteSavedReport,
  listSavedReports,
  runReportDefinition,
  runSavedReport,
  updateSavedReportSchedule,
} from "./saved-reports.js";
import { successResponse } from "@/utils/apiResponse.js";
import { crmService } from "./crm.service.js";
import { crmRecords } from "./crm.records.js";
import { getCompanySettings, updateCompanySettings } from "./company-settings.js";
import { listEmailTemplates, resetEmailTemplate, updateEmailTemplate } from "./email-templates.js";
import type { EmailTemplateKey } from "@/lib/email-template-tokens.js";
import { listNotifications, markAllNotificationsRead, markNotificationRead } from "./notifications.js";
import { createComment, listComments, listMentionable, type CommentEntityType } from "./comments.js";
import { createWorkflow, deleteWorkflow, listWorkflows, updateWorkflow } from "./workflows.js";
import { createCompany, getCompany, listCompanies, restoreCompany, trashCompany, updateCompany } from "./companies.js";
import { createContact, getContact, listContacts, restoreContact, trashContact, updateContact } from "./contacts.js";
import { createNote, listNotes, restoreNote, trashNote } from "./notes.js";
import { contentDisposition, listCrmFiles, openCrmFile, saveCrmFile } from "./files.js";
import { AppError } from "@/utils/appError.js";
import { importLeads } from "./leads-import.js";
import { getAssignmentSettings, updateAssignmentSettings } from "@/lib/assignment.js";
import { addTeamMember, createTeam, listTeams, removeTeamMember } from "./teams.js";
import { assignTag, assertAssignWriter, assertTagWriter, createTag, listTags, renameTag } from "./tags.js";
import {
  createCustomFieldDefinition,
  deleteCustomFieldDefinition,
  listCustomFieldDefinitions,
  updateCustomFieldDefinition,
} from "./custom-fields.js";

function actorFrom(req: Request) {
  return { actorId: req.user?.sub ?? null, ip: req.ip || null, role: req.user?.role };
}

function viewerFrom(req: Request) {
  return { userId: req.user!.sub, role: req.user!.role };
}

async function accessFrom(req: Request) {
  const roleScope = recordScope(req.user!.role);
  if (roleScope === "all") return { userId: req.user!.sub, scope: roleScope };
  const settings = await getCompanySettings();
  return {
    userId: req.user!.sub,
    scope: settings.staffRecordScope === "team" ? ("team" as const) : ("own" as const),
  };
}

export const crmController = {
  async listTickets(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await listTickets(req.query as never, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async getTicket(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await getTicket(req.params.id as string, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async createTicket(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.status(201).json(successResponse(await createTicket(req.body, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async updateTicket(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await updateTicket(req.params.id as string, req.body, actorFrom(req), await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async listApiKeys(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await listApiKeys()));
    } catch (error) {
      next(error);
    }
  },

  async issueApiKey(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      // The secret must not be cached anywhere between here and the browser.
      res.setHeader("Cache-Control", "no-store");
      res.status(201).json(successResponse(await issueApiKey(req.body, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async revokeApiKey(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await revokeApiKey(req.params.id as string, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async sendCampaign(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await sendCampaign(req.params.id as string, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async listSuppressions(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await listSuppressions(req.query as never)));
    } catch (error) {
      next(error);
    }
  },

  async addSuppression(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.status(201).json(successResponse(await addSuppression(req.body, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async removeSuppression(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await removeSuppression(req.params.id as string, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async listCampaigns(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await listCampaigns()));
    } catch (error) {
      next(error);
    }
  },

  async createCampaign(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.status(201).json(successResponse(await createCampaign(req.body, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async getCampaign(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await getCampaign(req.params.id as string)));
    } catch (error) {
      next(error);
    }
  },

  async updateCampaign(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await updateCampaign(req.params.id as string, req.body, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async deleteCampaign(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await deleteCampaign(req.params.id as string, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async listCampaignMembers(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await listCampaignMembers(req.params.id as string, req.query as never)));
    } catch (error) {
      next(error);
    }
  },

  async addCampaignMembers(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await addCampaignMembers(req.params.id as string, req.body, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async removeCampaignMember(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await removeCampaignMember(req.params.id as string, req.params.contactId as string, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async listArticles(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await listArticles(req.query as never, viewerFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async getArticle(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await getArticle(req.params.id as string, viewerFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async createArticle(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.status(201).json(successResponse(await createArticle(req.body, actorFrom(req), viewerFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async updateArticle(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await updateArticle(req.params.id as string, req.body, actorFrom(req), viewerFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async deleteArticle(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await deleteArticle(req.params.id as string, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async listWebhooks(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await listWebhooks()));
    } catch (error) {
      next(error);
    }
  },

  async createWebhook(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      // The signing secret must not be cached anywhere between here and the browser.
      res.setHeader("Cache-Control", "no-store");
      res.status(201).json(successResponse(await createWebhook(req.body, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async updateWebhook(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await updateWebhook(req.params.id as string, req.body, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async deleteWebhook(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await deleteWebhook(req.params.id as string, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async listWebhookDeliveries(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await listWebhookDeliveries(req.params.id as string)));
    } catch (error) {
      next(error);
    }
  },

  async listQuotas(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { month } = req.query as { month: string };
      res.json(successResponse(await listQuotas(month, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async quotaProgress(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { month } = req.query as { month: string };
      res.json(successResponse(await quotaProgress(month, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async setQuota(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await setQuota(req.body, actorFrom(req));
      res.status(result.replaced ? 200 : 201).json(successResponse(result));
    } catch (error) {
      next(error);
    }
  },

  async deleteQuota(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await deleteQuota(req.params.id as string, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  /** Streams the CSV batch by batch, waiting for the socket to drain and stopping if the client leaves. */
  async exportCsv(req: Request, res: Response, next: NextFunction): Promise<void> {
    let started = false;
    try {
      const entity = req.params.entity as ExportEntity;
      const stream = await startExport(entity, req.query as unknown as ExportQuery, actorFrom(req));
      let aborted = false;
      res.on("close", () => {
        aborted = !res.writableFinished;
      });
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", contentDisposition(stream.filename));
      res.setHeader("Cache-Control", "no-store");
      for await (const chunk of stream.chunks) {
        if (aborted) {
          await stream.chunks.return(undefined);
          return;
        }
        started = true;
        if (!res.write(chunk)) await new Promise<void>((resolve) => res.once("drain", resolve).once("close", resolve));
      }
      res.end();
    } catch (error) {
      // Once rows have gone out the status is sent; cut the connection so the file is visibly incomplete.
      if (started || res.headersSent) res.destroy(error as Error);
      else next(error);
    }
  },

  async addTicketMessage(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const message = await addTicketMessage(req.params.id as string, req.body, actorFrom(req), await accessFrom(req));
      res.status(201).json(successResponse(message));
    } catch (error) {
      next(error);
    }
  },

  async listSavedViews(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { module } = req.query as unknown as { module: ViewModule };
      res.json(successResponse(await listSavedViews(module, { userId: req.user!.sub, role: req.user!.role })));
    } catch (error) {
      next(error);
    }
  },

  async saveView(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await saveView(req.body, { userId: req.user!.sub, role: req.user!.role });
      res.status(result.replaced ? 200 : 201).json(successResponse(result.view));
    } catch (error) {
      next(error);
    }
  },

  async deleteSavedView(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await deleteSavedView(req.params.id as string, req.user!.sub)));
    } catch (error) {
      next(error);
    }
  },

  async search(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { q } = req.query as unknown as { q: string };
      res.json(successResponse(await crmSearch(q, { role: req.user!.role, access: await accessFrom(req) })));
    } catch (error) {
      next(error);
    }
  },

  async getOverview(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmService.getOverview()));
    } catch (error) {
      next(error);
    }
  },

  async listTasks(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as {
        page: number;
        limit: number;
        sort: "dueOn" | "-dueOn";
        filter: "open" | "done" | "overdue" | "all" | "archived";
        q?: string;
        trashed?: "1";
      };
      res.json(successResponse(await crmService.listTasks(query, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async getTask(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmService.getTask(req.params.id as string, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async getCalendar(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as { from: string; to: string };
      res.json(successResponse(await crmService.getCalendar(query, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async createTask(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const task = await crmService.createTask(req.body, req.user?.sub ?? null);
      res.status(201).json(successResponse(task));
    } catch (error) {
      next(error);
    }
  },

  async updateTask(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params as { id: string };
      res.json(successResponse(await crmService.updateTask(id, req.body, await accessFrom(req), req.user?.sub ?? null)));
    } catch (error) {
      next(error);
    }
  },

  async archiveTask(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params as { id: string };
      res.json(successResponse(await crmService.archiveTask(id, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async restoreTask(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params as { id: string };
      res.json(successResponse(await crmService.restoreTask(id, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async team(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse({ team: await crmRecords.team() }));
    } catch (error) {
      next(error);
    }
  },

  async listLeads(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as {
        q?: string;
        stage?: never;
        source?: string;
        tag?: string;
        customers?: string;
        page: number;
        limit: number;
        sort: "createdAt" | "-createdAt" | "updatedAt" | "-updatedAt" | "score" | "-score";
      };
      res.json(
        successResponse(
          await crmRecords.listLeads({
            ...query,
            customers: query.customers === "1",
          }, await accessFrom(req)),
        ),
      );
    } catch (error) {
      next(error);
    }
  },

  async getLead(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.getLead(req.params.id as string, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async createLead(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await crmRecords.createLead(req.body, req.user!.sub, await accessFrom(req));
      if ("warnings" in result) {
        res.json(successResponse(result));
        return;
      }
      res.status(201).json(successResponse(result));
    } catch (error) {
      next(error);
    }
  },

  async importLeads(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const csv = (req.body as { csv: string }).csv;
      res.json(successResponse(await importLeads(csv, req.user!.sub, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async leadDuplicates(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const email = (req.query as { email: string }).email;
      res.json(successResponse(await crmRecords.leadDuplicates(email, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async bulkLeadStage(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.bulkUpdateLeadStage(req.body, actorFrom(req), await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async updateLead(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.updateLead(req.params.id as string, req.body, actorFrom(req), await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async convertLead(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.convertLead(req.params.id as string, req.body, actorFrom(req), await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async listQuotes(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.listQuotes(req.query as never)));
    } catch (error) {
      next(error);
    }
  },

  async getQuote(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.getQuote(req.params.id as string)));
    } catch (error) {
      next(error);
    }
  },

  async createQuote(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const quote = await crmRecords.createQuote(req.body);
      res.status(201).json(successResponse(quote));
    } catch (error) {
      next(error);
    }
  },

  async sendQuote(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.markQuote(req.params.id as string, "SENT", actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async acceptQuote(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.markQuote(req.params.id as string, "ACCEPTED", actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async convertQuote(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.status(201).json(successResponse(await crmRecords.convertQuote(req.params.id as string, req.user!.sub)));
    } catch (error) {
      next(error);
    }
  },

  async inventory(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.inventory(req.query as never)));
    } catch (error) {
      next(error);
    }
  },

  async listOrders(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.listOrders(req.query as never)));
    } catch (error) {
      next(error);
    }
  },

  async getOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.getOrder(req.params.id as string)));
    } catch (error) {
      next(error);
    }
  },

  async updateOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.updateOrder(req.params.id as string, req.body, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async advanceOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.advanceOrder(req.params.id as string, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async reports(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as { from?: string; to?: string };
      res.json(successResponse(await crmReport(query, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  settings(_req: Request, res: Response): void {
    res.json(successResponse(crmRecords.settings()));
  },

  async getCompanySettings(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await getCompanySettings()));
    } catch (error) {
      next(error);
    }
  },

  async updateCompanySettings(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const settings = await updateCompanySettings(req.body, actorFrom(req));
      res.json(successResponse(settings));
    } catch (error) {
      next(error);
    }
  },

  async listSavedReports(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await listSavedReports(req.user!.sub)));
    } catch (error) {
      next(error);
    }
  },

  async createSavedReport(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = { actorId: req.user!.sub, ip: req.ip || null };
      res.status(201).json(successResponse(await createSavedReport(req.body, actor)));
    } catch (error) {
      next(error);
    }
  },

  async runReport(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await runReportDefinition(req.body.definition, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async runSavedReport(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await runSavedReport(req.params.id as string, req.user!.sub, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async updateSavedReportSchedule(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = { actorId: req.user!.sub, ip: req.ip || null };
      res.json(successResponse(await updateSavedReportSchedule(req.params.id as string, req.body.schedule, actor)));
    } catch (error) {
      next(error);
    }
  },

  async deleteSavedReport(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = { actorId: req.user!.sub, ip: req.ip || null };
      res.json(successResponse(await deleteSavedReport(req.params.id as string, actor)));
    } catch (error) {
      next(error);
    }
  },

  async listWorkflows(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await listWorkflows()));
    } catch (error) {
      next(error);
    }
  },

  async createWorkflow(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.status(201).json(successResponse(await createWorkflow(req.body, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async updateWorkflow(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await updateWorkflow(String(req.params.id), req.body, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async deleteWorkflow(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await deleteWorkflow(String(req.params.id), actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async listComments(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as { entityType: CommentEntityType; entityId: string };
      res.json(successResponse(await listComments(query, { userId: req.user!.sub, role: req.user!.role })));
    } catch (error) {
      next(error);
    }
  },

  async listMentionable(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as { entityType: CommentEntityType; entityId: string };
      res.json(successResponse(await listMentionable(query, { userId: req.user!.sub, role: req.user!.role })));
    } catch (error) {
      next(error);
    }
  },

  async createComment(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const comment = await createComment(req.body, { userId: req.user!.sub, role: req.user!.role, ip: req.ip || null });
      res.status(201).json(successResponse(comment));
    } catch (error) {
      next(error);
    }
  },

  async listNotifications(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as { page: number; limit: number; unread: boolean };
      res.json(successResponse(await listNotifications(req.user!.sub, query)));
    } catch (error) {
      next(error);
    }
  },

  async markNotificationRead(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await markNotificationRead(req.user!.sub, String(req.params.id))));
    } catch (error) {
      next(error);
    }
  },

  async markAllNotificationsRead(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await markAllNotificationsRead(req.user!.sub)));
    } catch (error) {
      next(error);
    }
  },

  async listEmailTemplates(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await listEmailTemplates()));
    } catch (error) {
      next(error);
    }
  },

  async updateEmailTemplate(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const view = await updateEmailTemplate(req.params.key as EmailTemplateKey, req.body, actorFrom(req));
      res.json(successResponse(view));
    } catch (error) {
      next(error);
    }
  },

  async resetEmailTemplate(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await resetEmailTemplate(req.params.key as EmailTemplateKey, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async getAssignment(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await getAssignmentSettings()));
    } catch (error) {
      next(error);
    }
  },

  async updateAssignment(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const userIds = (req.body as { userIds: string[] }).userIds;
      res.json(successResponse(await updateAssignmentSettings(userIds, actorFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async listTags(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const q = (req.query as { q?: string }).q;
      res.json(successResponse(await listTags(q)));
    } catch (error) {
      next(error);
    }
  },

  async createTag(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      assertTagWriter(req.user!.role);
      const result = await createTag((req.body as { name: string }).name);
      res.status(result.created ? 201 : 200).json(successResponse(result.tag));
    } catch (error) {
      next(error);
    }
  },

  async renameTag(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      assertTagWriter(req.user!.role);
      res.json(successResponse(await renameTag(req.params.id as string, (req.body as { name: string }).name)));
    } catch (error) {
      next(error);
    }
  },

  async assignTag(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const body = req.body as { tagId: string; entityType: "Lead" | "Contact" | "Company"; entityId: string; remove?: boolean };
      assertAssignWriter(req.user!.role, body.entityType);
      res.json(successResponse(await assignTag(body, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async listTeams(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse({ teams: await listTeams() }));
    } catch (error) {
      next(error);
    }
  },

  async createTeam(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { name } = req.body as { name: string };
      res.status(201).json(successResponse(await createTeam(name)));
    } catch (error) {
      next(error);
    }
  },

  async addTeamMember(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { userId } = req.body as { userId: string };
      res.status(201).json(successResponse(await addTeamMember(req.params.id as string, userId)));
    } catch (error) {
      next(error);
    }
  },

  async removeTeamMember(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { userId } = req.body as { userId: string };
      res.json(successResponse(await removeTeamMember(req.params.id as string, userId)));
    } catch (error) {
      next(error);
    }
  },

  async listCompanies(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as {
        q?: string;
        page: number;
        limit: number;
        sort: "name" | "-name";
        trashed?: "1";
      };
      res.json(successResponse(await listCompanies(query, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async createCompany(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const company = await createCompany(req.body, req.user!.sub);
      res.status(201).json(successResponse(company));
    } catch (error) {
      next(error);
    }
  },

  async getCompany(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await getCompany(req.params.id as string, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async updateCompany(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await updateCompany(req.params.id as string, req.body, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async trashCompany(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await trashCompany(req.params.id as string, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async restoreCompany(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await restoreCompany(req.params.id as string, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async listContacts(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as {
        q?: string;
        page: number;
        limit: number;
        sort: "name" | "-name";
        trashed?: "1";
      };
      res.json(successResponse(await listContacts(query, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async createContact(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.status(201).json(successResponse(await createContact(req.body, req.user!.sub)));
    } catch (error) {
      next(error);
    }
  },

  async getContact(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await getContact(req.params.id as string, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async updateContact(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await updateContact(req.params.id as string, req.body, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async trashContact(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await trashContact(req.params.id as string, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async restoreContact(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await restoreContact(req.params.id as string, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async listNotes(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as {
        entityType: "Lead" | "Contact" | "Company" | "Quote" | "Order";
        entityId: string;
        trashed?: "1";
      };
      res.json(successResponse(await listNotes(query, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async createNote(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const note = await createNote(req.body, actorFrom(req), await accessFrom(req));
      res.status(201).json(successResponse(note));
    } catch (error) {
      next(error);
    }
  },

  async trashNote(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await trashNote(req.params.id as string, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async restoreNote(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await restoreNote(req.params.id as string, await accessFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async listFiles(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as {
        entityType: "Lead" | "Contact" | "Company" | "Quote" | "Order" | "Expense";
        entityId: string;
      };
      res.json(
        successResponse(
          await listCrmFiles(query, { access: await accessFrom(req), role: req.user!.role }),
        ),
      );
    } catch (error) {
      next(error);
    }
  },

  async uploadFile(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.file) throw new AppError("Choose a file", 400, "VALIDATION_ERROR");
      const fields = req.body as {
        entityType: "Lead" | "Contact" | "Company" | "Quote" | "Order" | "Expense";
        entityId: string;
      };
      const saved = await saveCrmFile(
        {
          filename: req.file.originalname,
          body: req.file.buffer,
          entityType: fields.entityType,
          entityId: fields.entityId,
          uploadedById: req.user!.sub,
        },
        { access: await accessFrom(req), role: req.user!.role },
      );
      res.status(201).json(successResponse(saved));
    } catch (error) {
      next(error);
    }
  },

  async downloadFile(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const file = await openCrmFile(req.params.id as string, {
        access: await accessFrom(req),
        role: req.user!.role,
      });
      res.setHeader("Content-Type", file.mime);
      res.setHeader("Content-Length", String(file.size));
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Disposition", contentDisposition(file.filename));
      file.stream.on("error", next);
      file.stream.pipe(res);
    } catch (error) {
      next(error);
    }
  },

  async listCustomFields(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as { module?: "Lead" | "Contact" | "Company" };
      res.json(successResponse(await listCustomFieldDefinitions(query.module)));
    } catch (error) {
      next(error);
    }
  },

  async createCustomField(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const field = await createCustomFieldDefinition(req.body);
      res.status(201).json(successResponse(field));
    } catch (error) {
      next(error);
    }
  },

  async updateCustomField(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await updateCustomFieldDefinition(req.params.id as string, req.body)));
    } catch (error) {
      next(error);
    }
  },

  async deleteCustomField(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await deleteCustomFieldDefinition(req.params.id as string)));
    } catch (error) {
      next(error);
    }
  },

  async listAudit(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as unknown as {
        entityType?: string;
        entityId?: string;
        page: number;
        limit: number;
      };
      res.json(successResponse(await crmRecords.listAudit(query)));
    } catch (error) {
      next(error);
    }
  },
};

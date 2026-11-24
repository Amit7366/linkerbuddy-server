import type { Request, Response, NextFunction } from "express";
import { recordScope } from "@/lib/permissions.js";
import { successResponse } from "@/utils/apiResponse.js";
import { crmService } from "./crm.service.js";
import { crmRecords } from "./crm.records.js";
import { getCompanySettings, updateCompanySettings } from "./company-settings.js";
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
      const task = await crmService.createTask(req.body);
      res.status(201).json(successResponse(task));
    } catch (error) {
      next(error);
    }
  },

  async updateTask(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { id } = req.params as { id: string };
      res.json(successResponse(await crmService.updateTask(id, req.body, await accessFrom(req))));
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

  async reports(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.reports()));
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

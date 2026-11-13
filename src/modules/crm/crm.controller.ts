import type { Request, Response, NextFunction } from "express";
import { successResponse } from "@/utils/apiResponse.js";
import { crmService } from "./crm.service.js";
import { crmRecords } from "./crm.records.js";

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
      const query = req.query as unknown as { limit: number; filter: "open" | "done" | "overdue" | "all" };
      const tasks = await crmService.listTasks(query);
      res.json(successResponse({ tasks }));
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
      const { done } = req.body as { done: boolean };
      res.json(successResponse(await crmService.updateTask(id, done)));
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
        customers?: string;
        limit: number;
      };
      res.json(
        successResponse(
          await crmRecords.listLeads({
            ...query,
            customers: query.customers === "1",
          }),
        ),
      );
    } catch (error) {
      next(error);
    }
  },

  async getLead(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.getLead(req.params.id as string)));
    } catch (error) {
      next(error);
    }
  },

  async createLead(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const lead = await crmRecords.createLead(req.body, req.user!.sub);
      res.status(201).json(successResponse(lead));
    } catch (error) {
      next(error);
    }
  },

  async updateLead(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.updateLead(req.params.id as string, req.body)));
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
      res.json(successResponse(await crmRecords.markQuote(req.params.id as string, "SENT")));
    } catch (error) {
      next(error);
    }
  },

  async acceptQuote(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.markQuote(req.params.id as string, "ACCEPTED")));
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
      res.json(successResponse(await crmRecords.updateOrder(req.params.id as string, req.body)));
    } catch (error) {
      next(error);
    }
  },

  async advanceOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await crmRecords.advanceOrder(req.params.id as string)));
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
};

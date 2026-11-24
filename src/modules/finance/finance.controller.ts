import type { NextFunction, Request, Response } from "express";
import { AppError } from "@/utils/appError.js";
import { successResponse } from "@/utils/apiResponse.js";
import { contentDisposition } from "@/modules/crm/files.js";
import {
  createPaymentMethod,
  listPaymentMethods,
  updatePaymentMethod,
} from "./payment-methods.js";
import {
  createDraftInvoice,
  createInvoiceFromOrder,
  createInvoiceFromQuote,
  getInvoice,
  getInvoicePdf,
  listInvoices,
  sendInvoice as dispatchInvoice,
  updateDraftInvoice,
} from "./invoices.js";
import { createCreditNote, listCreditNotesForInvoice } from "./credit-notes.js";
import { getCompanyCredit, getPaymentPdf, listPayments, recordPayment, refundPayment } from "./payments.js";
import {
  createExpenseCategory,
  listExpenseCategories,
  updateExpenseCategory,
} from "./expense-categories.js";
import { createExpense, decideExpense, getExpense, listExpenses, updateExpense } from "./expenses.js";
import { getFinanceOverview } from "./overview.js";
import { exportProfitAndLossCsv, getProfitAndLoss } from "./profit-and-loss.js";
import { createAdjustment, exportTransactionsCsv, listTransactions } from "./transactions.js";
import { idempotencyKeySchema } from "./finance.validation.js";

function actorFrom(req: Request) {
  return { actorId: req.user?.sub ?? null, ip: req.ip || null };
}

function viewerFrom(req: Request) {
  return { userId: req.user!.sub, role: req.user!.role };
}

export const financeController = {
  status(_req: Request, res: Response): void {
    res.status(200).json(
      successResponse({
        module: "finance",
        ready: true,
      }),
    );
  },

  async overview(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await getFinanceOverview(req.query as never)));
    } catch (error) {
      next(error);
    }
  },

  async profitAndLoss(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as never;
      if ((req.query as { format?: string }).format === "csv") {
        const exported = await exportProfitAndLossCsv(query);
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", contentDisposition(exported.filename));
        res.status(200).send(exported.csv);
        return;
      }
      res.json(successResponse(await getProfitAndLoss(query)));
    } catch (error) {
      next(error);
    }
  },

  async listPaymentMethods(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const active = req.query.active as boolean | undefined;
      res.json(successResponse(await listPaymentMethods(active)));
    } catch (error) {
      next(error);
    }
  },

  async createPaymentMethod(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const method = await createPaymentMethod(req.body, actorFrom(req));
      res.status(201).json(successResponse(method));
    } catch (error) {
      next(error);
    }
  },

  async updatePaymentMethod(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const method = await updatePaymentMethod(req.params.id as string, req.body, actorFrom(req));
      res.json(successResponse(method));
    } catch (error) {
      next(error);
    }
  },

  async listInvoices(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await listInvoices(req.query as never, viewerFrom(req))));
    } catch (error) {
      next(error);
    }
  },

  async createInvoice(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const invoice = await createDraftInvoice(req.body, actorFrom(req));
      res.status(201).json(successResponse(invoice));
    } catch (error) {
      next(error);
    }
  },

  async createInvoiceFromQuote(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const invoice = await createInvoiceFromQuote(req.params.quoteId as string, actorFrom(req));
      res.status(201).json(successResponse(invoice));
    } catch (error) {
      next(error);
    }
  },

  async createInvoiceFromOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const invoice = await createInvoiceFromOrder(
        req.params.orderId as string,
        req.body ?? {},
        actorFrom(req),
      );
      res.status(201).json(successResponse(invoice));
    } catch (error) {
      next(error);
    }
  },

  async getInvoice(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const invoice = await getInvoice(req.params.id as string, viewerFrom(req));
      res.json(successResponse(invoice));
    } catch (error) {
      next(error);
    }
  },

  async getInvoicePdf(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { buffer, filename } = await getInvoicePdf(req.params.id as string, viewerFrom(req));
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", contentDisposition(filename));
      res.setHeader("Content-Length", String(buffer.length));
      res.status(200).send(buffer);
    } catch (error) {
      next(error);
    }
  },

  async createCreditNote(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const note = await createCreditNote(req.params.id as string, req.body, actorFrom(req));
      res.status(201).json(successResponse(note));
    } catch (error) {
      next(error);
    }
  },

  async listCreditNotes(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await listCreditNotesForInvoice(req.params.id as string)));
    } catch (error) {
      next(error);
    }
  },

  async sendInvoice(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const invoice = await dispatchInvoice(req.params.id as string, actorFrom(req), viewerFrom(req));
      res.json(successResponse(invoice));
    } catch (error) {
      next(error);
    }
  },

  async updateInvoice(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const invoice = await updateDraftInvoice(req.params.id as string, req.body, actorFrom(req));
      res.json(successResponse(invoice));
    } catch (error) {
      next(error);
    }
  },

  async listTransactions(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const query = req.query as never;
      if ((req.query as { format?: string }).format === "csv") {
        const exported = await exportTransactionsCsv(query);
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", contentDisposition(exported.filename));
        res.status(200).send(exported.csv);
        return;
      }
      res.json(successResponse(await listTransactions(query)));
    } catch (error) {
      next(error);
    }
  },

  async createAdjustment(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const result = await createAdjustment(req.body, actorFrom(req));
      res.status(201).json(successResponse(result));
    } catch (error) {
      next(error);
    }
  },

  async listPayments(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await listPayments(req.query as never)));
    } catch (error) {
      next(error);
    }
  },

  async createPayment(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const payment = await recordPayment(req.body, actorFrom(req), idempotencyKeyFrom(req));
      res.status(201).json(successResponse(payment));
    } catch (error) {
      next(error);
    }
  },

  async refundPayment(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const payment = await refundPayment(
        req.params.id as string,
        req.body,
        actorFrom(req),
        idempotencyKeyFrom(req),
      );
      res.status(201).json(successResponse(payment));
    } catch (error) {
      next(error);
    }
  },

  async getCompanyCredit(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await getCompanyCredit(req.params.companyId as string)));
    } catch (error) {
      next(error);
    }
  },

  async getPaymentPdf(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { buffer, filename } = await getPaymentPdf(req.params.id as string);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", contentDisposition(filename));
      res.setHeader("Content-Length", String(buffer.length));
      res.status(200).send(buffer);
    } catch (error) {
      next(error);
    }
  },

  async listExpenseCategories(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const active = req.query.active as boolean | undefined;
      res.json(successResponse(await listExpenseCategories(active)));
    } catch (error) {
      next(error);
    }
  },

  async createExpenseCategory(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const category = await createExpenseCategory(req.body, actorFrom(req));
      res.status(201).json(successResponse(category));
    } catch (error) {
      next(error);
    }
  },

  async updateExpenseCategory(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const category = await updateExpenseCategory(req.params.id as string, req.body, actorFrom(req));
      res.json(successResponse(category));
    } catch (error) {
      next(error);
    }
  },

  async listExpenses(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await listExpenses(req.query as never)));
    } catch (error) {
      next(error);
    }
  },

  async createExpense(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const expense = await createExpense(req.body, actorFrom(req));
      res.status(201).json(successResponse(expense));
    } catch (error) {
      next(error);
    }
  },

  async getExpense(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      res.json(successResponse(await getExpense(req.params.id as string)));
    } catch (error) {
      next(error);
    }
  },

  async updateExpense(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const expense = await updateExpense(req.params.id as string, req.body, actorFrom(req));
      res.json(successResponse(expense));
    } catch (error) {
      next(error);
    }
  },

  async decideExpense(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const expense = await decideExpense(req.params.id as string, req.body, actorFrom(req));
      res.json(successResponse(expense));
    } catch (error) {
      next(error);
    }
  },
};

function idempotencyKeyFrom(req: Request) {
  const raw = req.headers["idempotency-key"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (!value) return null;
  const parsed = idempotencyKeySchema.safeParse(value);
  if (!parsed.success) {
    throw new AppError("Idempotency-Key must be 1 to 128 characters", 400, "VALIDATION_ERROR");
  }
  return parsed.data;
}

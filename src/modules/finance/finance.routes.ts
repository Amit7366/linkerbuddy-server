import { Router } from "express";
import { z } from "zod";
import { authenticate } from "@/middleware/authenticate.js";
import { authorizeAnyPermission, authorizePermission } from "@/middleware/authorize.js";
import { validate } from "@/middleware/validate.js";
import { financeController } from "./finance.controller.js";
import {
  createExpenseCategorySchema,
  createExpenseSchema,
  createCreditNoteSchema,
  createInvoiceFromOrderSchema,
  createInvoiceSchema,
  createPaymentMethodSchema,
  createAdjustmentSchema,
  createPaymentSchema,
  decideExpenseSchema,
  listExpenseCategoriesQuerySchema,
  listExpensesQuerySchema,
  listInvoicesQuerySchema,
  listPaymentMethodsQuerySchema,
  listPaymentsQuerySchema,
  refundPaymentSchema,
  listTransactionsQuerySchema,
  overviewQuerySchema,
  profitAndLossQuerySchema,
  updateExpenseCategorySchema,
  updateExpenseSchema,
  updateInvoiceSchema,
  updatePaymentMethodSchema,
} from "./finance.validation.js";

const idParam = z.object({ id: z.string().min(1) });
const quoteIdParam = z.object({ quoteId: z.string().min(1) });
const orderIdParam = z.object({ orderId: z.string().min(1) });
const router = Router();

router.use(authenticate);

router.get("/", authorizePermission("finance:read"), financeController.status);
router.get(
  "/overview",
  authorizePermission("finance:read"),
  validate(overviewQuerySchema, "query"),
  financeController.overview,
);
router.get(
  "/profit-and-loss",
  authorizePermission("finance:read"),
  validate(profitAndLossQuerySchema, "query"),
  financeController.profitAndLoss,
);
router.get(
  "/transactions",
  authorizePermission("finance:read"),
  validate(listTransactionsQuerySchema, "query"),
  financeController.listTransactions,
);
router.post(
  "/transactions",
  authorizePermission("finance:admin"),
  validate(createAdjustmentSchema),
  financeController.createAdjustment,
);

router.get(
  "/payment-methods",
  authorizeAnyPermission("finance:read", "finance:write"),
  validate(listPaymentMethodsQuerySchema, "query"),
  financeController.listPaymentMethods,
);
router.post(
  "/payment-methods",
  authorizePermission("finance:admin"),
  validate(createPaymentMethodSchema),
  financeController.createPaymentMethod,
);
router.patch(
  "/payment-methods/:id",
  authorizePermission("finance:admin"),
  validate(idParam, "params"),
  validate(updatePaymentMethodSchema),
  financeController.updatePaymentMethod,
);

router.get(
  "/payments",
  authorizeAnyPermission("finance:read", "finance:write"),
  validate(listPaymentsQuerySchema, "query"),
  financeController.listPayments,
);
router.post(
  "/payments",
  authorizePermission("finance:write"),
  validate(createPaymentSchema),
  financeController.createPayment,
);
router.post(
  "/payments/:id/refund",
  authorizePermission("finance:write"),
  validate(idParam, "params"),
  validate(refundPaymentSchema),
  financeController.refundPayment,
);
router.get(
  "/payments/:id/pdf",
  authorizePermission("finance:read"),
  validate(idParam, "params"),
  financeController.getPaymentPdf,
);
router.get(
  "/companies/:companyId/credit",
  authorizeAnyPermission("finance:read", "finance:write"),
  validate(z.object({ companyId: z.string().min(1) }), "params"),
  financeController.getCompanyCredit,
);

router.get(
  "/invoices",
  authorizeAnyPermission("finance:read", "invoices:read"),
  validate(listInvoicesQuerySchema, "query"),
  financeController.listInvoices,
);
router.post(
  "/invoices",
  authorizePermission("finance:write"),
  validate(createInvoiceSchema),
  financeController.createInvoice,
);
router.post(
  "/invoices/from-quote/:quoteId",
  authorizePermission("finance:write"),
  validate(quoteIdParam, "params"),
  financeController.createInvoiceFromQuote,
);
router.post(
  "/invoices/from-order/:orderId",
  authorizePermission("finance:write"),
  validate(orderIdParam, "params"),
  validate(createInvoiceFromOrderSchema),
  financeController.createInvoiceFromOrder,
);
router.get(
  "/invoices/:id/pdf",
  authorizeAnyPermission("finance:read", "invoices:read", "finance:write"),
  validate(idParam, "params"),
  financeController.getInvoicePdf,
);
router.post(
  "/invoices/:id/credit-notes",
  authorizePermission("finance:write"),
  validate(idParam, "params"),
  validate(createCreditNoteSchema),
  financeController.createCreditNote,
);
router.get(
  "/invoices/:id/credit-notes",
  authorizeAnyPermission("finance:read", "finance:write"),
  validate(idParam, "params"),
  financeController.listCreditNotes,
);
router.post(
  "/invoices/:id/send",
  authorizePermission("finance:write"),
  validate(idParam, "params"),
  financeController.sendInvoice,
);
router.get(
  "/invoices/:id",
  authorizeAnyPermission("finance:read", "invoices:read"),
  validate(idParam, "params"),
  financeController.getInvoice,
);
router.patch(
  "/invoices/:id",
  authorizePermission("finance:write"),
  validate(idParam, "params"),
  validate(updateInvoiceSchema),
  financeController.updateInvoice,
);

router.get(
  "/expense-categories",
  authorizeAnyPermission("finance:read", "finance:write"),
  validate(listExpenseCategoriesQuerySchema, "query"),
  financeController.listExpenseCategories,
);
router.post(
  "/expense-categories",
  authorizePermission("finance:admin"),
  validate(createExpenseCategorySchema),
  financeController.createExpenseCategory,
);
router.patch(
  "/expense-categories/:id",
  authorizePermission("finance:admin"),
  validate(idParam, "params"),
  validate(updateExpenseCategorySchema),
  financeController.updateExpenseCategory,
);

router.get(
  "/expenses",
  authorizePermission("finance:read"),
  validate(listExpensesQuerySchema, "query"),
  financeController.listExpenses,
);
router.post(
  "/expenses",
  authorizePermission("finance:write"),
  validate(createExpenseSchema),
  financeController.createExpense,
);
router.post(
  "/expenses/:id/decide",
  authorizePermission("finance:approve"),
  validate(idParam, "params"),
  validate(decideExpenseSchema),
  financeController.decideExpense,
);
router.get(
  "/expenses/:id",
  authorizePermission("finance:read"),
  validate(idParam, "params"),
  financeController.getExpense,
);
router.patch(
  "/expenses/:id",
  authorizePermission("finance:write"),
  validate(idParam, "params"),
  validate(updateExpenseSchema),
  financeController.updateExpense,
);

export { router as financeRouter };

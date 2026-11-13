import type { FulfillmentStage, LeadStatus, PaymentStatus, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";

export const LEAD_STAGES: LeadStatus[] = [
  "NEW",
  "CONTACTED",
  "REPLIED",
  "QUALIFIED",
  "PROPOSAL",
  "NEGOTIATION",
  "CONVERTED",
  "LOST",
];

export const STAGE_LABEL: Record<LeadStatus, string> = {
  NEW: "New",
  CONTACTED: "Contacted",
  REPLIED: "Replied",
  QUALIFIED: "Qualified",
  PROPOSAL: "Proposal",
  NEGOTIATION: "Negotiation",
  CONVERTED: "Won",
  LOST: "Lost",
};

export const FULFILLMENT_STAGES: FulfillmentStage[] = [
  "CONFIRMED",
  "CONTENT_PENDING",
  "PUBLISHER_SUBMITTED",
  "LIVE_URL_RECEIVED",
  "QC_REVIEW",
  "DELIVERED",
];

export const FULFILLMENT_LABEL: Record<FulfillmentStage, string> = {
  CONFIRMED: "Confirmed",
  CONTENT_PENDING: "Content Pending",
  PUBLISHER_SUBMITTED: "Publisher Submitted",
  LIVE_URL_RECEIVED: "Live URL Received",
  QC_REVIEW: "QC Review",
  DELIVERED: "Delivered",
};

const leadSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  company: true,
  website: true,
  country: true,
  clientType: true,
  niche: true,
  channel: true,
  source: true,
  status: true,
  dealValue: true,
  notes: true,
  nextFollowUp: true,
  isCustomer: true,
  highValue: true,
  createdAt: true,
  updatedAt: true,
  owner: { select: { id: true, name: true, email: true } },
} satisfies Prisma.LeadSelect;

type LeadRow = Prisma.LeadGetPayload<{ select: typeof leadSelect }>;

function personLabel(person: { name: string | null; email: string } | null) {
  if (!person) return null;
  return person.name?.trim() || person.email;
}

function dateKey(value: Date | null) {
  if (!value) return null;
  return value.toISOString().slice(0, 10);
}

function presentLead(lead: LeadRow) {
  return {
    id: lead.id,
    contact: lead.name,
    email: lead.email,
    phone: lead.phone,
    company: lead.company?.trim() || lead.name,
    website: lead.website,
    country: lead.country,
    clientType: lead.clientType,
    niche: lead.niche,
    channel: lead.channel,
    source: lead.source,
    stage: lead.status,
    stageLabel: STAGE_LABEL[lead.status],
    value: lead.dealValue ?? 0,
    notes: lead.notes,
    nextFollowUp: dateKey(lead.nextFollowUp),
    isCustomer: lead.isCustomer || lead.status === "CONVERTED",
    highValue: lead.highValue,
    createdAt: lead.createdAt.toISOString(),
    updatedAt: lead.updatedAt.toISOString(),
    owner: lead.owner
      ? { id: lead.owner.id, name: personLabel(lead.owner) }
      : null,
  };
}

async function logActivity(leadId: string, label: string) {
  await prisma.crmActivity.create({ data: { leadId, label } });
}

function startOfDay(key: string) {
  return new Date(`${key}T00:00:00.000Z`);
}

export const crmRecords = {
  async team() {
    const users = await prisma.user.findMany({
      where: { role: { in: ["STAFF", "ADMIN", "SUPER_ADMIN"] } },
      orderBy: { name: "asc" },
      select: { id: true, name: true, email: true, role: true },
    });
    return users.map((user) => ({
      id: user.id,
      name: personLabel(user),
      email: user.email,
      role: user.role,
    }));
  },

  async listLeads(query: {
    q?: string;
    stage?: LeadStatus;
    source?: string;
    customers?: boolean;
    limit: number;
  }) {
    const q = query.q?.trim();
    const where: Prisma.LeadWhereInput = {
      ...(query.stage ? { status: query.stage } : {}),
      ...(query.source ? { source: query.source } : {}),
      ...(query.customers ? { OR: [{ isCustomer: true }, { status: "CONVERTED" }] } : {}),
      ...(q
        ? {
            AND: [
              {
                OR: [
                  { name: { contains: q, mode: "insensitive" } },
                  { email: { contains: q, mode: "insensitive" } },
                  { company: { contains: q, mode: "insensitive" } },
                  { country: { contains: q, mode: "insensitive" } },
                  { source: { contains: q, mode: "insensitive" } },
                ],
              },
            ],
          }
        : {}),
    };
    const [rows, total, sources] = await Promise.all([
      prisma.lead.findMany({
        where,
        orderBy: { updatedAt: "desc" },
        take: query.limit,
        select: leadSelect,
      }),
      prisma.lead.count({ where }),
      prisma.lead.findMany({
        distinct: ["source"],
        select: { source: true },
        orderBy: { source: "asc" },
      }),
    ]);
    return {
      leads: rows.map(presentLead),
      total,
      sources: sources.map((row) => row.source),
    };
  },

  async getLead(id: string) {
    const lead = await prisma.lead.findUnique({ where: { id }, select: leadSelect });
    if (!lead) throw new AppError("Lead not found", 404, "NOT_FOUND");
    const [activities, replies, calls, quotes, orders, tasks] = await Promise.all([
      prisma.crmActivity.findMany({
        where: { leadId: id },
        orderBy: { createdAt: "desc" },
        take: 25,
      }),
      prisma.leadReply.findMany({
        where: { leadId: id },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: { id: true, subject: true, createdAt: true },
      }),
      prisma.scheduledCall.findMany({
        where: { leadId: id },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: { id: true, status: true, createdAt: true },
      }),
      prisma.crmQuote.findMany({
        where: { leadId: id },
        orderBy: { createdAt: "desc" },
        select: { id: true, number: true, amountCents: true, status: true },
      }),
      prisma.order.findMany({
        where: { OR: [{ crmLeadId: id }, { billingEmail: lead.email }] },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: { id: true, orderNumber: true, totalCents: true, status: true },
      }),
      prisma.crmTask.count({ where: { leadId: id } }),
    ]);
    const timeline = [
      ...activities.map((item) => ({
        id: item.id,
        label: item.label,
        at: item.createdAt.toISOString(),
      })),
      ...replies.map((item) => ({
        id: `reply-${item.id}`,
        label: `Reply sent: ${item.subject}`,
        at: item.createdAt.toISOString(),
      })),
      ...calls.map((item) => ({
        id: `call-${item.id}`,
        label: `Strategy call ${item.status.toLowerCase().replace(/_/g, " ")}`,
        at: item.createdAt.toISOString(),
      })),
    ]
      .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
      .slice(0, 25);

    return {
      lead: presentLead(lead),
      timeline,
      quotes: quotes.map((quote) => ({
        id: quote.id,
        number: quote.number,
        amount: Math.round(quote.amountCents / 100),
        status: quote.status,
      })),
      orders: orders.map((order) => ({
        id: order.id,
        number: order.orderNumber,
        amount: Math.round(order.totalCents / 100),
        status: order.status,
      })),
      taskCount: tasks,
    };
  },

  async createLead(input: LeadWrite, actorId: string) {
    const email = input.email.trim().toLowerCase();
    const existing = await prisma.lead.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: { id: true },
    });
    if (existing) {
      throw new AppError("A lead with this email already exists", 409, "DUPLICATE_EMAIL");
    }
    const lead = await prisma.lead.create({
      data: leadData(input, email),
      select: leadSelect,
    });
    await logActivity(lead.id, "Lead created");
    void actorId;
    return presentLead(lead);
  },

  async updateLead(id: string, input: Partial<LeadWrite> & { stage?: LeadStatus }) {
    const current = await prisma.lead.findUnique({ where: { id } });
    if (!current) throw new AppError("Lead not found", 404, "NOT_FOUND");
    const data: Prisma.LeadUpdateInput = {};
    if (input.contact !== undefined) data.name = input.contact.trim();
    if (input.email !== undefined) data.email = input.email.trim().toLowerCase();
    if (input.company !== undefined) data.company = emptyToNull(input.company);
    if (input.country !== undefined) data.country = emptyToNull(input.country);
    if (input.clientType !== undefined) data.clientType = emptyToNull(input.clientType);
    if (input.niche !== undefined) data.niche = emptyToNull(input.niche);
    if (input.channel !== undefined) data.channel = emptyToNull(input.channel);
    if (input.source !== undefined) data.source = input.source?.trim() || current.source;
    if (input.value != null) data.dealValue = Math.max(0, Math.round(input.value));
    if (input.notes !== undefined) data.notes = emptyToNull(input.notes);
    if (input.nextFollowUp !== undefined) {
      data.nextFollowUp = input.nextFollowUp ? startOfDay(input.nextFollowUp) : null;
    }
    if (input.ownerId) data.owner = { connect: { id: input.ownerId } };
    else if (input.ownerId === null && current.ownerId) data.owner = { disconnect: true };
    if (input.stage && input.stage !== current.status) {
      data.status = input.stage;
      if (input.stage === "CONVERTED") data.isCustomer = true;
    }
    const lead = await prisma.lead.update({ where: { id }, data, select: leadSelect });
    if (input.stage && input.stage !== current.status) {
      await logActivity(id, `Pipeline stage moved to ${STAGE_LABEL[input.stage]}`);
    } else {
      await logActivity(id, "Contact details updated");
    }
    return presentLead(lead);
  },

  async listQuotes(query: { q?: string; status?: "DRAFT" | "SENT" | "ACCEPTED"; limit: number }) {
    const q = query.q?.trim();
    const where: Prisma.CrmQuoteWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(q
        ? {
            OR: [
              { number: { contains: q, mode: "insensitive" } },
              { lead: { company: { contains: q, mode: "insensitive" } } },
              { lead: { name: { contains: q, mode: "insensitive" } } },
            ],
          }
        : {}),
    };
    const [rows, total, sent, accepted] = await Promise.all([
      prisma.crmQuote.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: query.limit,
        include: {
          lead: { select: { company: true, name: true } },
          lines: { select: { id: true } },
        },
      }),
      prisma.crmQuote.count({ where }),
      prisma.crmQuote.count({ where: { status: "SENT" } }),
      prisma.crmQuote.aggregate({
        where: { status: "ACCEPTED" },
        _sum: { amountCents: true },
      }),
    ]);
    return {
      quotes: rows.map((quote) => ({
        id: quote.id,
        number: quote.number,
        client: quote.lead.company?.trim() || quote.lead.name,
        leadId: quote.leadId,
        placements: quote.lines.length,
        amount: Math.round(quote.amountCents / 100),
        status: quote.status,
        createdAt: quote.createdAt.toISOString(),
      })),
      total,
      sent,
      acceptedAmount: Math.round((accepted._sum.amountCents ?? 0) / 100),
    };
  },

  async getQuote(id: string) {
    const quote = await prisma.crmQuote.findUnique({
      where: { id },
      include: {
        lead: { select: { id: true, company: true, name: true } },
        lines: true,
        order: { select: { id: true, orderNumber: true } },
      },
    });
    if (!quote) throw new AppError("Quotation not found", 404, "NOT_FOUND");
    return {
      id: quote.id,
      number: quote.number,
      status: quote.status,
      markup: quote.markup,
      amount: Math.round(quote.amountCents / 100),
      note: quote.note,
      createdAt: quote.createdAt.toISOString(),
      client: quote.lead.company?.trim() || quote.lead.name,
      leadId: quote.lead.id,
      order: quote.order,
      lines: quote.lines.map((line) => ({
        id: line.id,
        listingId: line.listingId,
        domain: line.domain,
        niche: line.niche,
        country: line.country,
        dr: line.dr,
        price: Math.round(line.priceCents / 100),
      })),
    };
  },

  async createQuote(input: {
    leadId: string;
    listingIds: number[];
    markup: number;
    note?: string;
  }) {
    if (!input.listingIds.length) {
      throw new AppError("Select at least one website", 400, "EMPTY_QUOTE");
    }
    const lead = await prisma.lead.findUnique({ where: { id: input.leadId } });
    if (!lead) throw new AppError("Lead not found", 404, "NOT_FOUND");
    const listings = await prisma.marketplaceListing.findMany({
      where: { id: { in: input.listingIds } },
    });
    if (listings.length !== new Set(input.listingIds).size) {
      throw new AppError("One of the selected websites is no longer in the catalog", 400, "LISTING_MISSING");
    }
    const markup = Math.max(0, Math.min(200, Math.round(input.markup)));
    const subtotal = listings.reduce((sum, listing) => sum + listing.guestPostRegular * 100, 0);
    const amountCents = Math.round(subtotal * (1 + markup / 100));
    const count = await prisma.crmQuote.count();
    const number = `QT-${new Date().getFullYear()}-${String(count + 1).padStart(3, "0")}`;
    const quote = await prisma.crmQuote.create({
      data: {
        number,
        leadId: lead.id,
        markup,
        amountCents,
        note: emptyToNull(input.note),
        lines: {
          create: listings.map((listing) => ({
            listingId: listing.id,
            domain: listing.domain,
            niche: listing.niche,
            country: listing.country,
            dr: listing.dr,
            priceCents: listing.guestPostRegular * 100,
          })),
        },
      },
    });
    await logActivity(lead.id, `Quotation ${quote.number} drafted`);
    return this.getQuote(quote.id);
  },

  async markQuote(id: string, status: "SENT" | "ACCEPTED") {
    const quote = await prisma.crmQuote.findUnique({ where: { id } });
    if (!quote) throw new AppError("Quotation not found", 404, "NOT_FOUND");
    if (status === "SENT" && quote.status !== "DRAFT") {
      throw new AppError("Only a draft quotation can be marked sent", 400, "INVALID_STATUS");
    }
    if (status === "ACCEPTED" && quote.status !== "SENT") {
      throw new AppError("Only a sent quotation can be accepted", 400, "INVALID_STATUS");
    }
    await prisma.crmQuote.update({ where: { id }, data: { status } });
    await logActivity(
      quote.leadId,
      status === "SENT" ? `Quotation ${quote.number} marked sent` : `Quotation ${quote.number} accepted`,
    );
    return this.getQuote(id);
  },

  async convertQuote(id: string, actorId: string) {
    const quote = await prisma.crmQuote.findUnique({
      where: { id },
      include: { lines: true, lead: true, order: true },
    });
    if (!quote) throw new AppError("Quotation not found", 404, "NOT_FOUND");
    if (quote.status !== "ACCEPTED") {
      throw new AppError("Accept the quotation before creating an order", 400, "INVALID_STATUS");
    }
    if (quote.order) {
      throw new AppError("An order already exists for this quotation", 409, "ORDER_EXISTS");
    }
    const matched = quote.lead.userId
      ? quote.lead.userId
      : (
          await prisma.user.findFirst({
            where: { email: { equals: quote.lead.email, mode: "insensitive" } },
            select: { id: true },
          })
        )?.id;
    const userId = matched ?? actorId;
    const subtotal = quote.lines.reduce((sum, line) => sum + line.priceCents, 0);
    const stamp = new Date();
    const orderNumber = `LB-${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, "0")}${String(stamp.getDate()).padStart(2, "0")}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const deadline = new Date(stamp.getTime() + 7 * 24 * 60 * 60 * 1000);
    const order = await prisma.order.create({
      data: {
        orderNumber,
        userId,
        status: "ACCEPTED",
        paymentStatus: "UNPAID",
        fulfillmentStage: "CONFIRMED",
        currency: "usd",
        subtotalCents: subtotal,
        totalCents: quote.amountCents,
        billingName: quote.lead.name,
        billingEmail: quote.lead.email,
        billingPhone: quote.lead.phone?.trim() || "Not provided",
        billingCompany: quote.lead.company,
        addressLine1: "Recorded from CRM quotation",
        city: quote.lead.country || "Not provided",
        state: "Not provided",
        postalCode: "00000",
        country: quote.lead.country || "Not provided",
        notes: `Created from ${quote.number}`,
        deadline,
        crmLeadId: quote.leadId,
        crmQuoteId: quote.id,
        assigneeId: actorId,
        items: {
          create: quote.lines.map((line) => ({
            listingId: line.listingId,
            domain: line.domain,
            niche: line.niche,
            serviceType: "GUEST_POST",
            nicheType: "REGULAR",
            unitPriceCents: line.priceCents,
            quantity: 1,
            lineTotalCents: line.priceCents,
          })),
        },
        statusEvents: {
          create: {
            toStatus: "ACCEPTED",
            changedById: actorId,
            note: `Created from quotation ${quote.number}`,
          },
        },
      },
    });
    await prisma.lead.update({
      where: { id: quote.leadId },
      data: { status: "CONVERTED", isCustomer: true },
    });
    await logActivity(quote.leadId, `Accepted quote converted to order ${order.orderNumber}`);
    return { id: order.id, number: order.orderNumber };
  },

  async inventory(query: {
    q?: string;
    niche?: string;
    country?: string;
    dr?: "30-49" | "50-69" | "70+";
    ids?: string;
    limit: number;
  }) {
    const ids = query.ids
      ?.split(",")
      .map((part) => Number(part))
      .filter((id) => Number.isInteger(id) && id > 0)
      .slice(0, 40);
    const q = query.q?.trim();
    const where: Prisma.MarketplaceListingWhereInput = {
      ...(ids?.length ? { id: { in: ids } } : {}),
      ...(query.niche ? { niche: query.niche } : {}),
      ...(query.country ? { country: query.country } : {}),
      ...(query.dr === "30-49" ? { dr: { gte: 30, lte: 49 } } : {}),
      ...(query.dr === "50-69" ? { dr: { gte: 50, lte: 69 } } : {}),
      ...(query.dr === "70+" ? { dr: { gte: 70 } } : {}),
      ...(q
        ? {
            OR: [
              { domain: { contains: q, mode: "insensitive" } },
              { niche: { contains: q, mode: "insensitive" } },
              { country: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const [rows, total, niches, countries] = await Promise.all([
      prisma.marketplaceListing.findMany({
        where,
        orderBy: { domain: "asc" },
        take: ids?.length ? ids.length : query.limit,
        select: {
          id: true,
          domain: true,
          niche: true,
          country: true,
          dr: true,
          traffic: true,
          guestPostRegular: true,
          tat: true,
          owner: true,
        },
      }),
      prisma.marketplaceListing.count({ where }),
      prisma.marketplaceListing.findMany({ distinct: ["niche"], select: { niche: true }, orderBy: { niche: "asc" } }),
      prisma.marketplaceListing.findMany({
        distinct: ["country"],
        select: { country: true },
        orderBy: { country: "asc" },
      }),
    ]);
    return {
      sites: rows.map((site) => ({
        id: site.id,
        domain: site.domain,
        niche: site.niche,
        country: site.country,
        dr: site.dr,
        traffic: site.traffic,
        price: site.guestPostRegular,
        publishing: site.tat,
        adminAccess: site.owner === "Admin",
      })),
      total,
      niches: niches.map((row) => row.niche),
      countries: countries.map((row) => row.country),
    };
  },

  async listOrders(query: { q?: string; stage?: FulfillmentStage; limit: number }) {
    const q = query.q?.trim();
    const where: Prisma.OrderWhereInput = {
      ...(query.stage ? { fulfillmentStage: query.stage } : {}),
      ...(q
        ? {
            OR: [
              { orderNumber: { contains: q, mode: "insensitive" } },
              { billingName: { contains: q, mode: "insensitive" } },
              { billingCompany: { contains: q, mode: "insensitive" } },
              { billingEmail: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    };
    const [rows, active, delivered, unpaid] = await Promise.all([
      prisma.order.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: query.limit,
        select: {
          id: true,
          orderNumber: true,
          totalCents: true,
          status: true,
          paymentStatus: true,
          fulfillmentStage: true,
          deadline: true,
          billingName: true,
          billingCompany: true,
          createdAt: true,
        },
      }),
      prisma.order.count({
        where: {
          status: { notIn: ["CANCELLED", "REJECTED", "FAILED", "COMPLETE"] },
          OR: [{ fulfillmentStage: null }, { fulfillmentStage: { not: "DELIVERED" } }],
        },
      }),
      prisma.order.count({
        where: { OR: [{ fulfillmentStage: "DELIVERED" }, { status: "COMPLETE" }] },
      }),
      prisma.order.aggregate({
        where: { paymentStatus: { in: ["UNPAID", "PARTIAL"] }, status: { notIn: ["CANCELLED", "REJECTED"] } },
        _sum: { totalCents: true },
      }),
    ]);
    return {
      orders: rows.map((order) => ({
        id: order.id,
        number: order.orderNumber,
        client: order.billingCompany?.trim() || order.billingName,
        amount: Math.round(order.totalCents / 100),
        stage: order.fulfillmentStage,
        stageLabel: order.fulfillmentStage ? FULFILLMENT_LABEL[order.fulfillmentStage] : order.status,
        payment: order.paymentStatus,
        deadline: dateKey(order.deadline),
        createdAt: order.createdAt.toISOString(),
      })),
      active,
      delivered,
      unpaidAmount: Math.round((unpaid._sum.totalCents ?? 0) / 100),
    };
  },

  async getOrder(id: string) {
    const order = await prisma.order.findUnique({
      where: { id },
      include: { items: true, assignee: { select: { id: true, name: true, email: true } } },
    });
    if (!order) throw new AppError("Order not found", 404, "NOT_FOUND");
    return {
      id: order.id,
      number: order.orderNumber,
      client: order.billingCompany?.trim() || order.billingName,
      email: order.billingEmail,
      amount: Math.round(order.totalCents / 100),
      status: order.status,
      payment: order.paymentStatus,
      stage: order.fulfillmentStage,
      deadline: dateKey(order.deadline),
      liveUrl: order.liveUrl,
      notes: order.notes,
      createdAt: order.createdAt.toISOString(),
      assignee: personLabel(order.assignee),
      items: order.items.map((item) => ({
        id: item.id,
        domain: item.domain,
        niche: item.niche,
        price: Math.round(item.lineTotalCents / 100),
      })),
    };
  },

  async updateOrder(
    id: string,
    input: { stage?: FulfillmentStage; payment?: PaymentStatus; liveUrl?: string },
  ) {
    const order = await prisma.order.findUnique({ where: { id } });
    if (!order) throw new AppError("Order not found", 404, "NOT_FOUND");
    const liveUrl = input.liveUrl?.trim() ?? order.liveUrl ?? "";
    if (input.stage === "DELIVERED" && !liveUrl) {
      throw new AppError("Add a live URL before marking the order delivered", 400, "LIVE_URL_REQUIRED");
    }
    if (input.liveUrl !== undefined && input.liveUrl.trim() && !/^https?:\/\//i.test(input.liveUrl.trim())) {
      throw new AppError("Enter a URL starting with https:// or http://", 400, "INVALID_URL");
    }
    await prisma.order.update({
      where: { id },
      data: {
        ...(input.stage ? { fulfillmentStage: input.stage } : {}),
        ...(input.payment ? { paymentStatus: input.payment } : {}),
        ...(input.liveUrl !== undefined ? { liveUrl: input.liveUrl.trim() } : {}),
      },
    });
    if (order.crmLeadId && input.stage && input.stage !== order.fulfillmentStage) {
      await logActivity(order.crmLeadId, `Order ${order.orderNumber} moved to ${FULFILLMENT_LABEL[input.stage]}`);
    }
    return this.getOrder(id);
  },

  async advanceOrder(id: string) {
    const order = await prisma.order.findUnique({ where: { id } });
    if (!order) throw new AppError("Order not found", 404, "NOT_FOUND");
    const current = order.fulfillmentStage ?? "CONFIRMED";
    const index = FULFILLMENT_STAGES.indexOf(current);
    if (index < 0 || index >= FULFILLMENT_STAGES.length - 1) {
      return this.getOrder(id);
    }
    const next = FULFILLMENT_STAGES[index + 1]!;
    return this.updateOrder(id, { stage: next });
  },

  async reports() {
    const [leads, quotes, orders, owners] = await Promise.all([
      prisma.lead.findMany({
        select: { source: true, status: true, dealValue: true, ownerId: true, owner: { select: { name: true, email: true } } },
      }),
      prisma.crmQuote.findMany({ select: { amountCents: true, status: true } }),
      prisma.order.findMany({
        select: { totalCents: true, fulfillmentStage: true, status: true, paymentStatus: true },
      }),
      prisma.user.findMany({
        where: { role: { in: ["STAFF", "ADMIN", "SUPER_ADMIN"] } },
        select: { id: true, name: true, email: true },
      }),
    ]);
    const won = leads.filter((lead) => lead.status === "CONVERTED").length;
    const lost = leads.filter((lead) => lead.status === "LOST").length;
    const closed = won + lost;
    const sourceMap = new Map<string, number>();
    for (const lead of leads) sourceMap.set(lead.source, (sourceMap.get(lead.source) ?? 0) + 1);
    const delivered = orders.filter(
      (order) => order.fulfillmentStage === "DELIVERED" || order.status === "COMPLETE",
    );
    return {
      totalLeads: leads.length,
      wonRate: leads.length ? Number(((won / leads.length) * 100).toFixed(1)) : 0,
      closedWinRate: closed ? Math.round((100 * won) / closed) : 0,
      won,
      lost,
      deliveredValue: Math.round(delivered.reduce((sum, order) => sum + order.totalCents, 0) / 100),
      quoteVolume: Math.round(quotes.reduce((sum, quote) => sum + quote.amountCents, 0) / 100),
      sources: [...sourceMap.entries()]
        .map(([source, count]) => ({ source, count }))
        .sort((a, b) => b.count - a.count),
      team: owners.map((owner) => {
        const mine = leads.filter((lead) => lead.ownerId === owner.id);
        return {
          name: personLabel(owner),
          leads: mine.length,
          won: mine.filter((lead) => lead.status === "CONVERTED").length,
          openValue: mine
            .filter((lead) => !["CONVERTED", "LOST"].includes(lead.status))
            .reduce((sum, lead) => sum + (lead.dealValue ?? 0), 0),
        };
      }),
      fulfillment: FULFILLMENT_STAGES.map((stage) => ({
        stage: FULFILLMENT_LABEL[stage],
        count: orders.filter((order) => order.fulfillmentStage === stage).length,
      })),
    };
  },

  settings() {
    return {
      roles: [
        {
          role: "SUPER_ADMIN",
          title: "Super admin",
          detail: "Opens the CRM, the catalog, finance, and platform configuration.",
        },
        {
          role: "ADMIN",
          title: "Admin",
          detail: "Can manage orders and user records. The CRM screens stay closed.",
        },
        {
          role: "STAFF",
          title: "Staff",
          detail: "Can use the lead and call APIs. The CRM screens stay closed.",
        },
        {
          role: "CUSTOMER",
          title: "Customer",
          detail: "Buyer account only. A signed-in customer who opens the CRM is turned away.",
        },
      ],
      integrations: [
        { name: "Gmail / Microsoft 365", detail: "Thread linking is not connected." },
        { name: "WhatsApp Business", detail: "Opt-in messaging is not connected." },
        { name: "Website lead forms", detail: "The contact form and booked calls already create leads." },
        { name: "Billing", detail: "Card checkout is built and switched off. Orders stay unpaid until marked here." },
      ],
    };
  },
};

type LeadWrite = {
  contact: string;
  email: string;
  company?: string | null;
  country?: string | null;
  clientType?: string | null;
  niche?: string | null;
  channel?: string | null;
  source?: string | null;
  value?: number | null;
  notes?: string | null;
  nextFollowUp?: string | null;
  ownerId?: string | null;
};

function emptyToNull(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function leadData(input: LeadWrite, email: string): Prisma.LeadCreateInput {
  return {
    name: input.contact.trim(),
    email,
    company: emptyToNull(input.company),
    country: emptyToNull(input.country),
    clientType: emptyToNull(input.clientType),
    niche: emptyToNull(input.niche),
    channel: emptyToNull(input.channel),
    source: input.source?.trim() || "Manual",
    dealValue: Math.max(0, Math.round(input.value ?? 0)),
    notes: emptyToNull(input.notes),
    nextFollowUp: input.nextFollowUp ? startOfDay(input.nextFollowUp) : null,
    ...(input.ownerId ? { owner: { connect: { id: input.ownerId } } } : {}),
  };
}

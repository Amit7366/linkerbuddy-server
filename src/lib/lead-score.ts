import type { LeadStatus } from "@prisma/client";

/**
 * `Lead.score` is the sum of these three tables. Nothing in the request body
 * may set it. The migration `20261123000700_lead_score` backfill uses the same numbers.
 *
 * Stage: NEW 0, CONTACTED 5, REPLIED 10, QUALIFIED 20, PROPOSAL 30,
 * NEGOTIATION 40, CONVERTED 50, LOST 0.
 *
 * Monthly budget keys: under_500 5, 500_2k 15, 2k_5k 25, 5k_plus 40.
 * Any other budget, including none, is 0. `highValue` is unchanged.
 *
 * Source, after trimming, lowercasing, and turning underscores and repeated
 * spaces into single spaces: schedule call 20; whatsapp, referral, and
 * linkedin 15; manual and email outreach 10; website form and contact form 5.
 * Any other source is 0.
 */
export const STAGE_SCORE: Record<LeadStatus, number> = {
  NEW: 0,
  CONTACTED: 5,
  REPLIED: 10,
  QUALIFIED: 20,
  PROPOSAL: 30,
  NEGOTIATION: 40,
  CONVERTED: 50,
  LOST: 0,
};

export const BUDGET_SCORE: Record<string, number> = {
  under_500: 5,
  "500_2k": 15,
  "2k_5k": 25,
  "5k_plus": 40,
};

export const SOURCE_SCORE: Record<string, number> = {
  "schedule call": 20,
  whatsapp: 15,
  referral: 15,
  linkedin: 15,
  manual: 10,
  "email outreach": 10,
  "website form": 5,
  "contact form": 5,
};

export function normalizeLeadSource(source: string | null | undefined) {
  return (source ?? "").trim().toLowerCase().replaceAll("_", " ").replace(/\s+/g, " ");
}

export function leadScore(input: {
  status: LeadStatus;
  source?: string | null;
  monthlyBudget?: string | null;
}) {
  const stage = STAGE_SCORE[input.status] ?? 0;
  const budget = input.monthlyBudget ? (BUDGET_SCORE[input.monthlyBudget] ?? 0) : 0;
  const source = SOURCE_SCORE[normalizeLeadSource(input.source)] ?? 0;
  return stage + budget + source;
}

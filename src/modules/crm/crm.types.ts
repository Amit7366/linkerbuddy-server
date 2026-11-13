export type CrmTaskPriorityName = "LOW" | "MEDIUM" | "HIGH";

export interface CrmTaskItem {
  id: string;
  title: string;
  dueOn: string;
  overdue: boolean;
  dueToday: boolean;
  done: boolean;
  priority: CrmTaskPriorityName;
  leadLabel: string | null;
  ownerLabel: string | null;
}

export interface CrmOverview {
  metrics: {
    activeOpportunities: number;
    pipelineValue: number;
    pendingQuotations: number;
    overdueFollowUps: number;
    dueToday: number;
  };
  badges: {
    leads: number;
    tasks: number;
  };
  chart: { label: string; ordersCents: number; quotesCents: number }[];
  funnel: { stage: string; count: number }[];
  activity: {
    id: string;
    kind: "lead" | "call" | "order";
    title: string;
    description: string;
    at: string;
  }[];
}

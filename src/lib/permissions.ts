import { Role } from "@prisma/client";

export type Permission =
  | "crm:access"
  | "leads:read"
  | "leads:write"
  | "leads:archive"
  | "contacts:read"
  | "contacts:write"
  | "companies:read"
  | "companies:write"
  | "pipeline:write"
  | "quotes:read"
  | "quotes:write"
  | "orders:read"
  | "orders:manage"
  | "orders:price"
  | "tasks:read"
  | "tasks:write"
  | "invoices:read"
  | "tickets:read"
  | "tickets:write"
  | "invoices:write"
  | "finance:read"
  | "finance:write"
  | "finance:approve"
  | "finance:admin"
  | "settings:admin"
  | "users:read"
  | "users:write"
  | "marketplace:write"
  | "reviews:manage"
  | "promos:manage"
  | "cta:manage"
  | "dashboard:read"
  /** Save and run custom reports (F-056). Admin and super admin. */
  | "reports:custom"
  /** Download CSV exports of leads and the ledger (F-065). Super admin only. */
  | "data:export"
  /** See monthly quota progress (F-062). Staff see their own and their teams'; admins see all. */
  | "quotas:read"
  /** Set and remove quotas. Super admin only. */
  | "quotas:manage"
  /** Issue and revoke server-to-server API keys (F-063). Super admin only. */
  | "apikeys:manage"
  /** Add, change, and remove outbound webhook endpoints (F-063). Super admin only. */
  | "webhooks:manage"
  /** Write, publish, and delete knowledge-base articles and see drafts (F-064). Admin and super admin. */
  | "articles:write"
  /** Build campaign lists and, from T-103, send them (F-061). Super admin only. */
  | "campaigns:manage";

export type RecordScope = "own" | "team" | "all";

const ALL_PERMISSIONS: Permission[] = [
  "crm:access",
  "leads:read",
  "leads:write",
  "leads:archive",
  "contacts:read",
  "contacts:write",
  "companies:read",
  "companies:write",
  "pipeline:write",
  "quotes:read",
  "quotes:write",
  "orders:read",
  "orders:manage",
  "orders:price",
  "tasks:read",
  "tasks:write",
  "invoices:read",
  "invoices:write",
  "tickets:read",
  "tickets:write",
  "finance:read",
  "finance:write",
  "finance:approve",
  "finance:admin",
  "settings:admin",
  "users:read",
  "users:write",
  "marketplace:write",
  "reviews:manage",
  "promos:manage",
  "cta:manage",
  "dashboard:read",
  "reports:custom",
  "data:export",
  "quotas:read",
  "quotas:manage",
  "apikeys:manage",
  "webhooks:manage",
  "articles:write",
  "campaigns:manage",
];

const SALES_WORK: Permission[] = [
  "crm:access",
  "leads:read",
  "leads:write",
  "contacts:read",
  "contacts:write",
  "companies:read",
  "companies:write",
  "pipeline:write",
  "quotes:read",
  "quotes:write",
  "orders:read",
  "tasks:read",
  "tasks:write",
  "invoices:read",
  "tickets:read",
  "tickets:write",
  "quotas:read",
];

const rolePermissions: Record<Role, Permission[]> = {
  CUSTOMER: [],
  STAFF: SALES_WORK,
  ADMIN: [
    ...SALES_WORK,
    "leads:archive",
    "orders:manage",
    "invoices:write",
    "finance:read",
    "finance:write",
    "reports:custom",
    "articles:write",
  ],
  SUPER_ADMIN: ALL_PERMISSIONS,
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return rolePermissions[role].includes(permission);
}

/** Every role that holds `permission`, e.g. who may approve an expense. */
export function rolesWithPermission(permission: Permission): Role[] {
  return (Object.keys(rolePermissions) as Role[]).filter((role) => rolePermissions[role].includes(permission));
}

export function hasRole(role: Role, allowed: Role[]): boolean {
  return allowed.includes(role);
}

/** Admin and super admin see every record. Staff start at `own` until company settings say `team`. */
export function recordScope(role: Role): RecordScope {
  if (role === Role.ADMIN || role === Role.SUPER_ADMIN) return "all";
  return "own";
}

export function canAccessCRM(role: Role): boolean {
  return hasPermission(role, "crm:access");
}

export function canAccessSuperAdmin(role: Role): boolean {
  return role === Role.SUPER_ADMIN;
}

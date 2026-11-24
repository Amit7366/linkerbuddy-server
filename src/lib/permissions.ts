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
  | "dashboard:read";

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
  ],
  SUPER_ADMIN: ALL_PERMISSIONS,
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return rolePermissions[role].includes(permission);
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

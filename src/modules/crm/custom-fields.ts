import { Prisma, type CustomFieldType } from "@prisma/client";
import { prisma } from "@/lib/prisma.js";
import { AppError } from "@/utils/appError.js";

export const CUSTOM_FIELD_MODULES = ["Lead", "Contact", "Company"] as const;
export type CustomFieldModule = (typeof CUSTOM_FIELD_MODULES)[number];

type Db = Prisma.TransactionClient | typeof prisma;

export type CustomFieldView = {
  key: string;
  label: string;
  fieldType: CustomFieldType;
  required: boolean;
  value: string | number | null;
};

const KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;

function presentDefinition(row: {
  id: string;
  module: string;
  key: string;
  label: string;
  fieldType: CustomFieldType;
  required: boolean;
}) {
  return {
    id: row.id,
    module: row.module,
    key: row.key,
    label: row.label,
    fieldType: row.fieldType,
    required: row.required,
  };
}

function storedValue(value: Prisma.JsonValue): string | number | null {
  if (typeof value === "string" || typeof value === "number") return value;
  return null;
}

export async function listCustomFieldDefinitions(module?: CustomFieldModule) {
  const rows = await prisma.customFieldDefinition.findMany({
    where: module ? { module } : {},
    orderBy: [{ module: "asc" }, { label: "asc" }, { id: "asc" }],
  });
  return { fields: rows.map(presentDefinition) };
}

export async function createCustomFieldDefinition(input: {
  module: CustomFieldModule;
  key: string;
  label: string;
  fieldType: CustomFieldType;
  required?: boolean;
}) {
  const key = input.key.trim().toLowerCase();
  if (!KEY_PATTERN.test(key)) {
    throw new AppError("Use a key of letters, numbers, and underscores", 400, "VALIDATION_ERROR");
  }
  const label = input.label.trim();
  if (!label) throw new AppError("Field label is required", 400, "VALIDATION_ERROR");
  try {
    const row = await prisma.customFieldDefinition.create({
      data: {
        module: input.module,
        key,
        label,
        fieldType: input.fieldType,
        required: input.required === true,
      },
    });
    return presentDefinition(row);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new AppError("A field with this key already exists", 409, "DUPLICATE_FIELD");
    }
    throw error;
  }
}

export async function updateCustomFieldDefinition(
  id: string,
  input: { label?: string; required?: boolean },
) {
  const current = await prisma.customFieldDefinition.findUnique({ where: { id } });
  if (!current) throw new AppError("Field not found", 404, "NOT_FOUND");
  const label = input.label?.trim();
  if (input.label !== undefined && !label) throw new AppError("Field label is required", 400, "VALIDATION_ERROR");
  const row = await prisma.customFieldDefinition.update({
    where: { id },
    data: {
      ...(label ? { label } : {}),
      ...(input.required !== undefined ? { required: input.required } : {}),
    },
  });
  return presentDefinition(row);
}

export async function deleteCustomFieldDefinition(id: string) {
  const current = await prisma.customFieldDefinition.findUnique({ where: { id }, select: { id: true } });
  if (!current) throw new AppError("Field not found", 404, "NOT_FOUND");
  await prisma.customFieldDefinition.delete({ where: { id } });
  return { id };
}

export async function customFieldsByEntity(module: CustomFieldModule, entityIds: string[]) {
  const definitions = await prisma.customFieldDefinition.findMany({
    where: { module },
    orderBy: [{ label: "asc" }, { id: "asc" }],
  });
  const values = entityIds.length
    ? await prisma.customFieldValue.findMany({
        where: { entityId: { in: entityIds }, definition: { module } },
      })
    : [];
  const byEntity = new Map<string, Map<string, string | number | null>>();
  for (const value of values) {
    const current = byEntity.get(value.entityId) ?? new Map();
    current.set(value.definitionId, storedValue(value.value));
    byEntity.set(value.entityId, current);
  }
  const result = new Map<string, CustomFieldView[]>();
  for (const entityId of entityIds) {
    const stored = byEntity.get(entityId);
    result.set(
      entityId,
      definitions.map((definition) => ({
        key: definition.key,
        label: definition.label,
        fieldType: definition.fieldType,
        required: definition.required,
        value: stored?.get(definition.id) ?? null,
      })),
    );
  }
  return result;
}

function normalizeFieldValue(
  definition: { label: string; fieldType: CustomFieldType; required: boolean },
  raw: string | number | null | undefined,
) {
  if (raw === undefined || raw === null || raw === "") {
    if (definition.required) throw new AppError(`${definition.label} is required`, 400, "VALIDATION_ERROR");
    return null;
  }
  if (definition.fieldType === "NUMBER") {
    const value = typeof raw === "number" ? raw : Number(String(raw).trim());
    if (!Number.isFinite(value)) throw new AppError(`Enter a number for ${definition.label}`, 400, "VALIDATION_ERROR");
    return value;
  }
  if (typeof raw !== "string") throw new AppError(`Enter text for ${definition.label}`, 400, "VALIDATION_ERROR");
  const value = raw.trim();
  if (!value) {
    if (definition.required) throw new AppError(`${definition.label} is required`, 400, "VALIDATION_ERROR");
    return null;
  }
  if (value.length > 500) throw new AppError(`${definition.label} is too long`, 400, "VALIDATION_ERROR");
  return value;
}

export async function saveCustomFields(
  db: Db,
  module: CustomFieldModule,
  entityId: string,
  input: Record<string, string | number | null>,
) {
  const definitions = await db.customFieldDefinition.findMany({ where: { module } });
  const byKey = new Map(definitions.map((definition) => [definition.key, definition]));
  for (const key of Object.keys(input)) {
    if (byKey.has(key)) continue;
    const other = await db.customFieldDefinition.findFirst({ where: { key } });
    if (other && other.module !== module) {
      throw new AppError(`${other.label} is not a ${module.toLowerCase()} field`, 400, "VALIDATION_ERROR");
    }
    throw new AppError(`Unknown field ${key}`, 400, "VALIDATION_ERROR");
  }
  for (const definition of definitions) {
    if (!definition.required) continue;
    const raw = input[definition.key];
    if (raw === undefined || raw === null || raw === "") {
      throw new AppError(`${definition.label} is required`, 400, "VALIDATION_ERROR");
    }
  }
  for (const [key, raw] of Object.entries(input)) {
    const definition = byKey.get(key);
    if (!definition) continue;
    const value = normalizeFieldValue(definition, raw);
    if (value === null) {
      await db.customFieldValue.deleteMany({ where: { definitionId: definition.id, entityId } });
      continue;
    }
    await db.customFieldValue.upsert({
      where: { definitionId_entityId: { definitionId: definition.id, entityId } },
      create: { definitionId: definition.id, entityId, value },
      update: { value },
    });
  }
}

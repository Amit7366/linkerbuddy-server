import { config } from "dotenv";
import { z } from "zod";

config();

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().default(4000),
  DATABASE_URL: z.string().min(1),
  CLIENT_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_ACCESS_EXPIRES_IN: z.string().default("15m"),
  JWT_REFRESH_EXPIRES_IN: z.string().default("2h"),
  REFRESH_COOKIE_NAME: z.string().default("refreshToken"),
  STRIPE_SECRET_KEY: z.string().optional().default(""),
  STRIPE_WEBHOOK_SECRET: z.string().optional().default(""),
  SMTP_HOST: z.string().default("smtp.gmail.com"),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().optional().default(""),
  SMTP_PASS: z.string().optional().default(""),
  SMTP_FROM: z.string().optional().default(""),
  NOTIFY_EMAIL: z.string().email().optional().default("omit9090@gmail.com"),
  DEFAULT_MEET_URL: z.string().optional().default(""),
  CLOUDFLARE_API_TOKEN: z.string().optional().default(""),
  CLOUDFLARE_ZONE_ID: z.string().optional().default(""),
  CLOUDFLARE_HOSTNAME: z.string().optional().default(""),
  FILE_STORAGE_DIR: z.string().optional().default(""),
  /** Shared secret for `POST /api/v1/internal/jobs/daily`. Empty disables the job. */
  INTERNAL_JOB_SECRET: z.string().optional().default(""),
  /** Shared secret from the Next.js auth proxy. When it matches, rate limits trust `X-Client-IP`. Empty ignores the header. */
  AUTH_PROXY_SECRET: z.string().optional().default(""),
  /** Public base of this API, e.g. https://api.example.com/api/v1. When set, campaign mail offers
   * one-click unsubscribe (RFC 8058) to mail apps; the link in the email works either way. */
  PUBLIC_API_URL: z.string().url().optional().or(z.literal("")).default(""),
});

export type Env = z.infer<typeof envSchema>;

function parseEnv(): Env {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    console.error("Invalid environment variables:", result.error.flatten().fieldErrors);
    process.exit(1);
  }

  return result.data;
}

export const env = parseEnv();

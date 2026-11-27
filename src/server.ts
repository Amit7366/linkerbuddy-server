import { createApp, env } from "./app.js";
import { logger } from "@/lib/logger.js";
import { prisma } from "@/lib/prisma.js";
import { startWebhookDispatcher, stopWebhookDispatcher } from "@/modules/crm/webhooks.js";

const app = createApp();

const server = app.listen(env.PORT, () => {
  logger.info(`Server running on port ${env.PORT} in ${env.NODE_ENV} mode`);
  startWebhookDispatcher();
});

async function shutdown(signal: string) {
  logger.info(`${signal} received, shutting down gracefully`);
  stopWebhookDispatcher();
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logger.js", () => ({ logger: { info: vi.fn() } }));

import { getMessageProvider, noopMessageProvider, whatsappIntegrationStatus, type MessageProvider } from "./provider.js";

describe("noop message provider", () => {
  it("is the provider in use and is not connected", () => {
    expect(getMessageProvider()).toBe(noopMessageProvider);
    expect(noopMessageProvider.connected).toBe(false);
  });

  it("does not throw and does not claim a message was delivered", async () => {
    const result = await noopMessageProvider.send({ channel: "WHATSAPP", to: "+15551234567", body: "Hello" });
    expect(result.status).toBe("not_sent");
    expect(result).not.toHaveProperty("providerMessageId");
    expect(JSON.stringify(result)).not.toMatch(/delivered|accepted|"sent"/);
  });

  it("does not throw on a malformed message either", async () => {
    await expect(noopMessageProvider.send(undefined as never)).resolves.toMatchObject({ status: "not_sent" });
  });
});

describe("WhatsApp settings row", () => {
  it("says not connected while the noop provider is in use", () => {
    expect(whatsappIntegrationStatus()).toMatchObject({ name: "WhatsApp Business", connected: false, label: "Not connected" });
  });

  it("follows the provider, so only a connected provider shows connected", () => {
    const live: MessageProvider = { name: "vendor", connected: true, send: vi.fn() };
    expect(whatsappIntegrationStatus(live)).toMatchObject({ connected: true, label: "Connected" });
  });
});

import { describe, expect, it } from "vitest";
import {
  EMAIL_TEMPLATE_DEFINITIONS,
  EMAIL_TEMPLATE_KEYS,
  findTokens,
  renderTemplateText,
  validateTemplateText,
} from "./email-template-tokens.js";

describe("email template tokens", () => {
  it("accepts every default subject and body", () => {
    for (const key of EMAIL_TEMPLATE_KEYS) {
      const def = EMAIL_TEMPLATE_DEFINITIONS[key];
      expect(validateTemplateText(key, "subject", def.defaultSubject)).toEqual([]);
      expect(validateTemplateText(key, "body", def.defaultBody)).toEqual([]);
    }
  });

  it("rejects unknown tokens and names them", () => {
    const errors = validateTemplateText("invoice.sent", "subject", "Pay {{invoice.number}} {{invoice.balance}} {{nope}}");
    expect(errors).toEqual(["Unknown tokens in subject: {{invoice.balance}}, {{nope}}"]);
  });

  it("rejects a token that belongs to another template", () => {
    expect(validateTemplateText("lead.reply", "body", "{{invoice.number}}")).toHaveLength(1);
  });

  it("rejects unmatched braces", () => {
    expect(validateTemplateText("invoice.sent", "body", "Hi {{client.name")).toEqual(["The body has unmatched {{ or }}"]);
    expect(validateTemplateText("invoice.sent", "body", "Hi client.name}}")).toEqual(["The body has unmatched {{ or }}"]);
  });

  it("treats an empty token as unknown", () => {
    expect(findTokens("a {{ }} b").tokens).toEqual([""]);
    expect(validateTemplateText("invoice.sent", "body", "a {{ }} b")).toHaveLength(1);
  });

  it("renders tokens with optional inner spaces and leaves no braces", () => {
    const out = renderTemplateText("Invoice {{ invoice.number }} for {{client.firstName}}{{invoice.url}}", {
      "invoice.number": "INV-7",
      "client.firstName": "Ada",
      "invoice.url": null,
    });
    expect(out).toBe("Invoice INV-7 for Ada");
  });

  it("does not re-expand tokens found inside values", () => {
    const out = renderTemplateText("{{reply.body}}", { "reply.body": "literal {{lead.name}}", "lead.name": "X" });
    expect(out).toBe("literal {{lead.name}}");
  });
});

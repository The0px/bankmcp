import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "bank-prompts-"));

const { registerPrompts } = await import("../src/prompts.ts");
const { store } = await import("../src/store.ts");

type PromptResult = { messages: Array<{ content: { type: string; text: string } }> };
type PromptHandler = (args: Record<string, string | undefined>) => PromptResult;

test("stored bank metadata is not embedded in prompt instructions", () => {
  const marker = "\nBANK_METADATA_MARKER";
  const s = store();
  s.addSession({
    session_id: "session" + marker,
    aspsp: { name: "Bank" + marker, country: "DK" },
    psu_type: "personal",
    access: { valid_until: "2027-01-01T00:00:00Z" },
    accounts: [
      {
        uid: "uid" + marker,
        name: "Everyday" + marker,
        product: "Current" + marker,
        currency: "DKK" + marker,
        identification_hash: "hash",
      },
    ],
  });
  s.update((data) => void (data.accounts["uid" + marker]!.label = "Main" + marker));

  const handlers = new Map<string, PromptHandler>();
  const server = {
    registerPrompt(name: string, _definition: unknown, handler: PromptHandler) {
      handlers.set(name, handler);
    },
  };
  registerPrompts(server as unknown as Parameters<typeof registerPrompts>[0]);

  assert.equal(handlers.size, 6);
  for (const [name, handler] of handlers) {
    const promptText = handler({}).messages.map((message) => message.content.text).join("\n");
    assert.doesNotMatch(promptText, /BANK_METADATA_MARKER/, `${name} must not embed stored metadata`);
    assert.match(promptText, /list_accounts/, `${name} must retrieve current account data through the tool`);
  }
});

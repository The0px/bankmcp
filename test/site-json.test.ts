import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stringifyForInlineScript } from "../scripts/site/json.ts";

const bankName = "North <Branch> & Trust > Savings\u2028\u2029";

test("inline JSON escapes HTML-significant characters and preserves the values", () => {
  const metadata = { name: bankName };
  const json = stringifyForInlineScript(metadata, 1);

  assert.doesNotMatch(json, /[<>&\u2028\u2029]/);
  assert.deepEqual(JSON.parse(json), metadata);
});

test("generated bank pages use the inline JSON serializer", () => {
  const dir = mkdtempSync(join(tmpdir(), "bank-site-test-"));
  const docs = join(dir, "docs");
  const banks = join(docs, "banks");
  const script = fileURLToPath(new URL("../scripts/site.ts", import.meta.url));

  try {
    mkdirSync(banks, { recursive: true });
    copyFileSync(new URL("../docs/index.html", import.meta.url), join(docs, "index.html"));
    writeFileSync(join(banks, "banks.json"), JSON.stringify({
      fetched: "2026-01-01",
      countries: [{
        code: "dk",
        name: "Denmark",
        banks: [{ name: bankName, max_consent_days: null, customer_types: ["personal"], beta: false }],
      }],
    }));

    execFileSync(process.execPath, [script], { cwd: dir });

    const page = readFileSync(join(banks, "dk", "index.html"), "utf8");
    const json = page.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
    assert.ok(json);
    assert.doesNotMatch(json, /[<>&\u2028\u2029]/);

    const graph: Array<{ "@type": string; itemListElement?: Array<{ name: string }> }> = JSON.parse(json)["@graph"];
    const list = graph.find((entry) => entry["@type"] === "ItemList");
    assert.equal(list?.itemListElement?.[0]?.name, bankName);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

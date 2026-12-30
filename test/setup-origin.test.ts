import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "bank-origin-"));
process.env.BASE_URL = "https://bank.example";
process.env.SETUP_TOKEN = "synthetic-setup-token";
delete process.env.BANKMCP_LOCAL;
for (const k of ["EB_APP_ID", "EB_PRIVATE_KEY", "EB_PRIVATE_KEY_PATH", "ADMIN_PASSWORD", "ADMIN_PASSWORD_HASH"]) delete process.env[k];
const { createApp } = await import("../src/app.ts");
const { fromAnotherSite } = await import("../src/setup.ts");

const server = createApp({ remote: true }).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const port = (server.address() as AddressInfo).port;
after(() => server.close());

// node:http, because fetch does not let a caller set Sec-Fetch-Site or Origin.
function send(method: string, path: string, headers: Record<string, string> = {}, token = true): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers: { "Content-Type": "application/x-www-form-urlencoded", ...(token ? { "X-Setup-Token": "synthetic-setup-token" } : {}), ...headers } }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end(method === "POST" ? "app_id=nope" : undefined);
  });
}

test("every setup form is refused when it comes from another website", async () => {
  for (const path of ["/setup", "/setup/register", "/setup/complete"]) {
    for (const headers of [{ "Sec-Fetch-Site": "cross-site" }, { "Sec-Fetch-Site": "same-site" }, { Origin: "https://evil.example" }, { Origin: "http://bank.example" }, { Origin: "null" }] as Record<string, string>[]) {
      const res = await send("POST", path, headers);
      assert.equal(res.status, 403, `${path} ${JSON.stringify(headers)}`);
      assert.match(res.body, /Setup form refused[\s\S]*https:\/\/bank\.example/);
    }
  }
});

test("the server's own setup form still reaches validation", async () => {
  for (const headers of [{ "Sec-Fetch-Site": "same-origin", Origin: "https://bank.example" }, { Origin: "https://bank.example" }, { Origin: `http://127.0.0.1:${port}` }, {}] as Record<string, string>[]) {
    const res = await send("POST", "/setup", headers);
    assert.equal(res.status, 400, JSON.stringify(headers));
    assert.match(res.body, /should be a UUID/);
  }
});

test("the emailed link may arrive from outside, and pages let browsers name their own origin", async () => {
  assert.notEqual((await send("GET", "/setup/complete?state=x&oobCode=y", { "Sec-Fetch-Site": "cross-site" })).status, 403);
  // With no-referrer, browsers send "Origin: null" for the server's own forms too.
  assert.equal((await send("GET", "/")).headers["referrer-policy"], "same-origin");
});

test("Sec-Fetch-Site decides when a browser sends it; ports are part of the address", () => {
  assert.equal(fromAnotherSite({ "sec-fetch-site": "same-origin", origin: "null" }, "https://localhost:8080"), false);
  assert.equal(fromAnotherSite({ "sec-fetch-site": "none" }, "https://localhost:8080"), false);
  assert.equal(fromAnotherSite({ origin: "http://localhost:3000", host: "localhost:8080" }, "https://localhost:8080"), true);
  assert.equal(fromAnotherSite({ origin: "http://bank.example" }, "https://bank.example"), true);
  assert.equal(fromAnotherSite({ origin: "https://bank.example" }, "https://bank.example", "http://proxy"), false);
  assert.equal(fromAnotherSite({ origin: "http://localhost:8080" }, "https://bank.example", "http://localhost:8080"), false);
});


test("same-origin browser requests still need the fork's setup token", async () => {
  for (const path of ["/setup", "/setup/register", "/setup/complete"]) {
    const res = await send("POST", path, { "Sec-Fetch-Site": "same-origin", Origin: "https://bank.example" }, false);
    assert.equal(res.status, 403);
    assert.match(res.body, /SETUP_TOKEN/);
  }
  assert.equal((await send("GET", "/setup/complete?state=x&oobCode=y", {}, false)).status, 403);
});

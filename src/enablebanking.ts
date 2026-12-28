// Thin typed client for the Enable Banking API. Every request carries an
// RS256 JWT signed with the application's private key (see the quick start at
// https://enablebanking.com/docs/api/quick-start/).
import { createPrivateKey, createSign, type KeyObject } from "node:crypto";
import { config, readPrivateKey } from "./config.ts";

export interface Amount {
  currency: string;
  amount: string;
}

export interface Aspsp {
  name: string;
  country: string;
  logo?: string;
  psu_types?: string[];
  maximum_consent_validity?: number;
  sandbox?: boolean;
  beta?: boolean;
}

export interface AccountResource {
  uid: string;
  account_id?: { iban?: string; other?: { identification?: string; scheme_name?: string } };
  name?: string;
  product?: string;
  currency: string;
  cash_account_type?: string;
  identification_hash: string;
}

export interface Balance {
  name?: string;
  balance_amount: Amount;
  balance_type: string;
  reference_date?: string;
  last_change_date_time?: string;
}

export interface Transaction {
  entry_reference?: string;
  transaction_id?: string;
  transaction_amount: Amount;
  credit_debit_indicator: "CRDT" | "DBIT";
  status: string;
  booking_date?: string;
  value_date?: string;
  transaction_date?: string;
  creditor?: { name?: string };
  debtor?: { name?: string };
  creditor_account?: { iban?: string; other?: { identification?: string } };
  debtor_account?: { iban?: string; other?: { identification?: string } };
  remittance_information?: string[];
  bank_transaction_code?: { code?: string; sub_code?: string; description?: string };
  merchant_category_code?: string;
  balance_after_transaction?: Amount;
  note?: string;
}

export interface Session {
  session_id: string;
  accounts: AccountResource[];
  aspsp: { name: string; country: string };
  psu_type: string;
  access: { valid_until: string };
}

export interface SessionStatus {
  status: string;
  accounts: string[];
  aspsp: { name: string; country: string };
  access: { valid_until: string };
  created: string;
  authorized?: string;
  closed?: string;
}

export interface Application {
  name: string;
  kid: string;
  environment: "SANDBOX" | "PRODUCTION";
  redirect_urls: string[];
  active: boolean;
}

const CONSENT_GONE_CODES = new Set(["EXPIRED_SESSION", "CLOSED_SESSION", "REVOKED_SESSION", "SESSION_DOES_NOT_EXIST"]);
const TERMINAL_CONSENT_STATUSES = new Set(["EXPIRED", "CLOSED", "REVOKED"]);
// Only expose recognized protocol codes, never an arbitrary error-field string.
const PUBLIC_ERROR_CODES = new Set([
  ...CONSENT_GONE_CODES, "ASPSP_RATE_LIMIT_EXCEEDED", "ASPSP_ERROR", "WRONG_REQUEST_PARAMETERS",
]);

export class EnableBankingError extends Error {
  status: number;
  body: string;
  readonly code?: string;
  readonly retryAfterSeconds?: number;
  constructor(status: number, body: string, retryAfter?: string | null) {
    // The body stays on `.body` for server-side classification. It is not part of
    // the message, so a log of the error object does not repeat tokens from it.
    super(`Enable Banking API ${status}`);
    this.status = status;
    this.body = body;
    try {
      const parsed = JSON.parse(body) as { error?: unknown } | null;
      if (typeof parsed?.error === "string") this.code = parsed.error;
    } catch { /* No structured error code. */ }
    const delay = retryAfter?.trim() ?? "";
    if (/^\d{1,6}$/.test(delay) && Number(delay) <= 7 * 86_400) this.retryAfterSeconds = Number(delay);
  }
  /** True when Enable Banking refuses because the application has not been activated yet. */
  get applicationInactive(): boolean {
    return this.status === 403 && /not active/i.test(this.body);
  }
  get rateLimited(): boolean {
    return this.status === 429 || this.code === "ASPSP_RATE_LIMIT_EXCEEDED";
  }
  /** Only a structured session error confirms a lost consent. */
  get consentGone(): boolean {
    return !this.rateLimited && this.code !== undefined && CONSENT_GONE_CODES.has(this.code);
  }
  /** The status and an allowlisted error code; safe for logs and assistant output. */
  get summary(): string {
    return `${this.status}${this.code && PUBLIC_ERROR_CODES.has(this.code) ? ` ${this.code}` : ""}`;
  }
}

const SECRETISH = /bearer|\btoken\b|eyJ|pem|secret|authorization/i;

/** Safe to show an AI client or a browser. Never includes the upstream body. */
export function publicEnableBankingError(err: EnableBankingError): string {
  if (err.rateLimited) {
    const wait = err.retryAfterSeconds;
    return "The bank is temporarily limiting requests. " + (wait === undefined ? "Try again later." : `Retry after ${wait} seconds.`);
  }
  return `Enable Banking returned ${err.status}.`;
}

/** Safe to write to the server log. Upstream bodies are omitted; other messages are kept only when they do not look like a token. */
export function logSafeDetail(err: unknown): string {
  if (err instanceof EnableBankingError) return `HTTP ${err.status}`;
  const message = err instanceof Error ? err.message : "request failed";
  if (SECRETISH.test(message)) return "request failed";
  return message.slice(0, 200);
}

// --- JWT ---

let keyObject: KeyObject | undefined;
let cachedToken: { value: string; exp: number } | undefined;

/** Forget the loaded key and token, e.g. after the setup page stored a new key. */
export function resetKeyCache(): void {
  keyObject = undefined;
  cachedToken = undefined;
}

const b64url = (input: Buffer | string) => Buffer.from(input).toString("base64url");

export function signJwt(appId: string, key: KeyObject, now: number): string {
  const header = b64url(JSON.stringify({ typ: "JWT", alg: "RS256", kid: appId }));
  const payload = b64url(JSON.stringify({ iss: "enablebanking.com", aud: "api.enablebanking.com", iat: now, exp: now + 3600 }));
  const signature = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(key).toString("base64url");
  return `${header}.${payload}.${signature}`;
}

export function makeJwt(now = Math.floor(Date.now() / 1000)): string {
  if (cachedToken && cachedToken.exp - now > 300) return cachedToken.value;
  keyObject ??= createPrivateKey(readPrivateKey());
  cachedToken = { value: signJwt(config.appId, keyObject, now), exp: now + 3600 };
  return cachedToken.value;
}

// --- HTTP ---

async function api<T>(method: string, path: string, body?: unknown, query?: Record<string, string | undefined>): Promise<T> {
  const url = new URL(path, config.apiBase);
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${makeJwt()}`,
      Accept: "application/json",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new EnableBankingError(res.status, text, res.headers.get("retry-after"));
  return (text ? JSON.parse(text) : {}) as T;
}

export interface TransactionPage {
  transactions: Transaction[];
  continuation_key?: string;
}

/** Asks Enable Banking about an application with a key that is not stored yet (the setup page). */
export async function checkApplication(appId: string, pem: string): Promise<Application> {
  const jwt = signJwt(appId, createPrivateKey(pem), Math.floor(Date.now() / 1000));
  const res = await fetch(new URL("/application", config.apiBase), { headers: { Authorization: `Bearer ${jwt}`, Accept: "application/json" } });
  const text = await res.text();
  if (!res.ok) throw new EnableBankingError(res.status, text, res.headers.get("retry-after"));
  return JSON.parse(text) as Application;
}

export const eb = {
  getApplication: () => api<Application>("GET", "/application"),

  listAspsps: async (country: string) => (await api<{ aspsps: Aspsp[] }>("GET", "/aspsps", undefined, { country })).aspsps,

  startAuthorization: (input: { aspsp: Aspsp; state: string; redirectUrl: string; validUntil: Date; psuType?: string }) =>
    api<{ url: string; authorization_id: string; psu_id_hash: string }>("POST", "/auth", {
      access: { valid_until: input.validUntil.toISOString() },
      aspsp: { name: input.aspsp.name, country: input.aspsp.country },
      state: input.state,
      redirect_url: input.redirectUrl,
      psu_type: input.psuType ?? "personal",
    }),

  createSession: (code: string) => api<Session>("POST", "/sessions", { code }),
  getSession: (sessionId: string) => api<SessionStatus>("GET", `/sessions/${sessionId}`),
  deleteSession: (sessionId: string) => api<unknown>("DELETE", `/sessions/${sessionId}`),

  getBalances: async (accountUid: string) => (await api<{ balances: Balance[] }>("GET", `/accounts/${accountUid}/balances`)).balances,

  getTransactionPage: (accountUid: string, opts: { dateFrom?: string; dateTo?: string; continuationKey?: string } = {}) =>
    api<TransactionPage>("GET", `/accounts/${accountUid}/transactions`, undefined, {
      date_from: opts.dateFrom,
      date_to: opts.dateTo,
      continuation_key: opts.continuationKey,
    }),
};

/** Ask the authoritative session endpoint to confirm a terminal status. An unavailable check proves nothing unless the original structured code says the session is gone. */
export async function sessionLost(sessionId: string, err: EnableBankingError): Promise<string | undefined> {
  if (err.rateLimited || err.applicationInactive || err.status < 400 || err.status >= 500) return undefined;
  try {
    const live = (await eb.getSession(sessionId)).status;
    if (TERMINAL_CONSENT_STATUSES.has(live)) return live;
    if (live === "AUTHORIZED") return undefined;
  } catch (e) {
    if (e instanceof EnableBankingError && (e.consentGone || (e.status === 404 && !e.rateLimited))) return "EXPIRED";
  }
  return err.consentGone ? "EXPIRED" : undefined;
}

/** Give the retry time without echoing any bank error text. */
export function rateLimitMessage(bank: string, err: EnableBankingError, now = Date.now()): string {
  const wait = err.retryAfterSeconds;
  const when = wait !== undefined ? `after ${new Date(now + wait * 1000).toISOString().slice(0, 16)}Z (${wait} seconds)` : "later; banks allow only a few reads a day without the account holder present, so it can take until tomorrow";
  return `${bank} refused the request because too many were made (${err.summary}). The consent is still valid: do not run start_consent. Try again ${when}.`;
}

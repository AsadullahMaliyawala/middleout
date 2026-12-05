import { createHmac, sign, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { home } from "../src/store";

/** What GitHub hands back when the App is registered, kept on this machine only. */
export interface Credentials {
  id: number;
  slug: string;
  html_url: string;
  pem: string;
  webhook_secret: string;
  /** Where GitHub sends events: a smee.io channel while developing, the server's own URL in production. */
  webhook_url: string;
}

export const credentialsFile = () => join(home(), "app", "credentials.json");

/**
 * The App's registration (GitHub's "app manifest"): the least access Middleout needs. Issues: write, to label and
 * comment on hidden text. Checks: write, for the pull request check. Contents and pull requests: read only.
 */
export const manifest = (webhookUrl: string, redirectUrl: string) => ({
  name: "Middleout Guard", // "Middleout" is reserved by an existing @middleout account
  url: "https://github.com/AsadullahMaliyawala/middleout",
  description: "Stops backdoors your AI coding agent was tricked into writing, and flags hidden instructions in issues and pull requests.",
  hook_attributes: { url: webhookUrl, active: true },
  redirect_url: redirectUrl,
  public: false,
  default_permissions: { issues: "write", checks: "write", contents: "read", pull_requests: "read", metadata: "read" },
  default_events: ["issues", "issue_comment", "pull_request", "check_run", "check_suite"],
});

export function saveCredentials(c: Credentials): void {
  mkdirSync(dirname(credentialsFile()), { recursive: true });
  writeFileSync(credentialsFile(), JSON.stringify(c, null, 2), { mode: 0o600 });
}

export function loadCredentials(): Credentials {
  if (!existsSync(credentialsFile())) throw new Error("No GitHub App registered yet. Run: npm run app:setup");
  return JSON.parse(readFileSync(credentialsFile(), "utf8"));
}

/** True when `header` (X-Hub-Signature-256) is GitHub's signature of `body` with the App's webhook secret. */
export function verifySignature(secret: string, body: string, header?: string): boolean {
  const want = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
  const got = Buffer.from(header ?? "");
  return got.length === want.length && timingSafeEqual(got, want);
}

/** A 10-minute token proving we are the App (RS256 JWT signed with its private key). */
export function appJwt(appId: number, pem: string, now = Math.floor(Date.now() / 1000)): string {
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: now - 60, exp: now + 540, iss: String(appId) })}`;
  return `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), pem).toString("base64url")}`;
}

const call = (token: string, method: string, path: string, body?: unknown, accept = "application/vnd.github+json") =>
  fetch(`https://api.github.com${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: accept, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "middleout-app" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/** Calls the GitHub REST API; throws with GitHub's message when the call fails. */
export async function api<T = unknown>(token: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await call(token, method, path, body);
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** Downloads raw bytes (a file's content, a repo snapshot); undefined when it doesn't exist. */
export async function download(token: string, path: string): Promise<Buffer | undefined> {
  const res = await call(token, "GET", path, undefined, "application/vnd.github.raw");
  if (res.status === 404) return undefined;
  if (!res.ok) throw new Error(`GET ${path}: ${res.status} ${await res.text()}`);
  return Buffer.from(await res.arrayBuffer());
}

/** A short-lived token for acting on the repos of one installation. */
export const installationToken = async (c: Credentials, installation: number) =>
  (await api<{ token: string }>(appJwt(c.id, c.pem), "POST", `/app/installations/${installation}/access_tokens`)).token;

/** The `data:` payloads in a chunk of a server-sent event stream (how smee.io relays webhooks while developing). */
export const sseData = (chunk: string): string[] =>
  chunk
    .split(/\r?\n\r?\n/)
    .map((block) =>
      block
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n"),
    )
    .filter(Boolean);

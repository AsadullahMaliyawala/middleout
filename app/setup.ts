import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { esc } from "../src/util";
import { type Credentials, credentialsFile, manifest, saveCredentials } from "./github";

/**
 * Registers the Middleout GitHub App on your account through GitHub's manifest flow: this page sends the settings
 * to GitHub, you click "Create", and GitHub hands the App's keys back to this machine only.
 */
const PORT = 3790;
const state = randomBytes(16).toString("hex");

if (existsSync(credentialsFile())) {
  console.log(`A GitHub App is already registered (${credentialsFile()}). Delete that file to register a new one.`);
  process.exit(1);
}

// While developing, GitHub delivers events to a smee.io channel; pass a URL to use your own server instead.
const webhookUrl = process.argv[2] ?? (await fetch("https://smee.io/new", { redirect: "manual" })).headers.get("location") ?? "";
if (!webhookUrl.startsWith("https://")) throw new Error("Couldn't get a webhook URL. Pass one: npm run app:setup -- https://…");

const settings = manifest(webhookUrl, `http://localhost:${PORT}/done`);
const page = (body: string) =>
  `<!doctype html><meta charset="utf-8"><title>Middleout GitHub App</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 16px;color:#1f2328}
button{font:inherit;padding:10px 18px;border-radius:8px;border:0;background:#2563eb;color:#fff;cursor:pointer}
code{background:#f3f4f6;padding:1px 5px;border-radius:4px}li{margin:4px 0}</style>${body}`;

const start = page(`<h1>Register the Middleout GitHub App</h1>
<p>GitHub will create the App on your account. It can only be installed on your own repositories until you make it public.</p>
<p>It asks for the least access it needs:</p><ul>
<li><b>Issues: read and write</b>, to label and comment on issues that hide text from people</li>
<li><b>Checks: read and write</b>, to show its pull request check</li>
<li><b>Contents</b> and <b>pull requests: read only</b>, to read the code it checks</li></ul>
<p>Events go to <code>${esc(webhookUrl)}</code>. The App's private key comes back to this computer only.</p>
<form method="post" action="https://github.com/settings/apps/new?state=${state}">
<input type="hidden" name="manifest" value="${esc(JSON.stringify(settings))}">
<button>Continue to GitHub</button></form>`);

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  if (url.pathname !== "/done") return void res.writeHead(200, { "content-type": "text/html" }).end(start);
  const code = url.searchParams.get("code");
  if (url.searchParams.get("state") !== state || !code) return void res.writeHead(400).end("This link didn't come from this setup.");
  const reply = await fetch(`https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`, {
    method: "POST",
    headers: { Accept: "application/vnd.github+json", "User-Agent": "middleout-app" },
  });
  if (!reply.ok) return void res.writeHead(502).end(`GitHub refused: ${reply.status} ${await reply.text()}`);
  const app = (await reply.json()) as Omit<Credentials, "webhook_url">;
  saveCredentials({
    id: app.id,
    slug: app.slug,
    html_url: app.html_url,
    pem: app.pem,
    webhook_secret: app.webhook_secret,
    webhook_url: webhookUrl,
  });
  const install = `${app.html_url}/installations/new`;
  res.writeHead(200, { "content-type": "text/html" }).end(
    page(`<h1>✓ Middleout is registered</h1><p>Last step: <a href="${esc(install)}">install it on a repository</a>.
Pick a test repository first. Then start the App with <code>npm run app:start</code>.</p>`),
  );
  console.log(
    `\n✓ Registered ${app.html_url}\n  Keys saved to ${credentialsFile()}\n  Install it: ${install}\n  Then run: npm run app:start`,
  );
  server.close();
});

server.listen(PORT, "127.0.0.1", () => {
  const url = `http://localhost:${PORT}`;
  console.log(`Open ${url} to register the Middleout GitHub App on your account.`);
  const opener =
    process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : [process.platform === "darwin" ? "open" : "xdg-open", [url]];
  spawn(opener[0] as string, opener[1] as string[], { stdio: "ignore", detached: true }).unref();
});

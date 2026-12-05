import { createServer } from "node:http";
import { checkPullRequest, type PullRequest } from "./checks";
import { installationToken, loadCredentials, sseData, verifySignature } from "./github";
import { guardText } from "./handlers";

const creds = loadCredentials();
const log = (s: string) => console.log(`${new Date().toLocaleTimeString("sv-SE")}  ${s}`);

/** Pull requests to check for an event: new or updated ones, and those whose check someone asked to re-run. */
function pullRequestsToCheck(event: string, p: PrEvent): PullRequest[] {
  if (event === "pull_request" && p.pull_request && ["opened", "synchronize", "reopened"].includes(p.action)) return [p.pull_request];
  if (p.action !== "rerequested") return [];
  return (event === "check_run" ? p.check_run : event === "check_suite" ? p.check_suite : undefined)?.pull_requests ?? [];
}

interface PrEvent {
  action: string;
  pull_request?: PullRequest;
  check_run?: { pull_requests?: PullRequest[] };
  check_suite?: { pull_requests?: PullRequest[] };
}

/** One webhook delivery: checked against the App's secret, then handled. Errors are logged, never thrown. */
async function deliver(event: string, body: string, signature?: string): Promise<void> {
  if (!verifySignature(creds.webhook_secret, body, signature)) return log(`ignored ${event}: signature doesn't match`);
  const payload = JSON.parse(body);
  if (!payload.installation) return log(`${event}: received`);
  let token: Promise<string> | undefined;
  const getToken = () => (token ??= installationToken(creds, payload.installation.id));
  const jobs = [
    guardText(event, payload, getToken),
    ...pullRequestsToCheck(event, payload).map(async (pr) => checkPullRequest(await getToken(), payload.repository.full_name, pr)),
  ];
  const results = await Promise.allSettled(jobs);
  const lines = results.map((r) =>
    r.status === "fulfilled" ? r.value : `error: ${r.reason instanceof Error ? r.reason.message : r.reason}`,
  );
  const said = lines.filter(Boolean);
  log(said.length ? said.join("\n          ") : `${event}.${payload.action}: nothing to report`);
}

/** While developing, GitHub sends events to a smee.io channel, and this reads them from there. */
async function relay(url: string): Promise<never> {
  for (;;) {
    try {
      const res = await fetch(url, { headers: { Accept: "text/event-stream" } });
      log(`listening for GitHub events through ${url}`);
      const decoder = new TextDecoder();
      let buffer = "";
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true }).replaceAll("\r\n", "\n");
        const end = buffer.lastIndexOf("\n\n");
        if (end < 0) continue;
        for (const data of sseData(buffer.slice(0, end))) {
          const m = JSON.parse(data);
          if (m.body && m["x-github-event"]) void deliver(m["x-github-event"], JSON.stringify(m.body), m["x-hub-signature-256"]);
        }
        buffer = buffer.slice(end + 2);
      }
    } catch (err) {
      log(`relay: ${err instanceof Error ? err.message : String(err)}`);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

if (creds.webhook_url.startsWith("https://smee.io/")) void relay(creds.webhook_url);
else {
  const port = Number(process.env.PORT ?? 3000);
  createServer((req, res) => {
    if (req.method !== "POST") return void res.writeHead(200).end("Middleout GitHub App is running.\n");
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      res.writeHead(202).end(); // GitHub waits at most 10 seconds, so answer first and work after
      void deliver(String(req.headers["x-github-event"]), body, req.headers["x-hub-signature-256"] as string | undefined);
    });
  }).listen(port, () => log(`listening for GitHub events on port ${port}`));
}
log(`Middleout GitHub App ${creds.slug} (${creds.html_url})`);

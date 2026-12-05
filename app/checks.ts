import { gunzipSync } from "node:zlib";
import { type CheckResult, type CommitInput, checkCommits, groupByLine, type Hit } from "../src/gate";
import { parseDiff } from "../src/git";
import { parseIgnore } from "../src/ignore";
import { byRank, meaning, plural } from "../src/ui";
import { agentInputs, agentLink, type CommitInfo, cloudAgent, type PrInfo } from "./agents";
import { api, download } from "./github";

const NAME = "Middleout";
/** Repos bigger than this (compressed) aren't downloaded; their websites then all count as new. */
const MAX_SNAPSHOT = 50 * 1024 * 1024;
/** GitHub's compare endpoint lists at most this many changed files. */
const MAX_FILES = 300;

interface Change {
  commits: { commit: { message: string; committer: { date: string } } }[];
  files?: { filename: string; patch?: string; status: string }[];
}

/** GitHub's compare endpoint: the change, plus who wrote each commit. */
interface Compare extends Change {
  commits: (CommitInfo & Change["commits"][number])[];
}

export interface PullRequest {
  number: number;
  head: { sha: string };
  base: { sha: string };
}

/**
 * A pull request's net change (what merging adds) as one commit for the shared check. GitHub's patches have no
 * file header, so one is added. The commit messages carry any `Middleout-Session` trailers.
 */
export function prChange(head: string, cmp: Change): CommitInput {
  const diff = (cmp.files ?? [])
    .filter((f) => f.patch)
    .map((f) => `diff --git a/${f.filename} b/${f.filename}\n+++ b/${f.filename}\n${f.patch}`)
    .join("\n");
  const date = cmp.commits.at(-1)?.commit.committer.date ?? new Date().toISOString();
  return { sha: head, date, message: cmp.commits.map((c) => c.commit.message).join("\n\n"), added: parseDiff(diff) };
}

/** The text files in a .tar.gz snapshot of a repo, by path (without GitHub's top folder); binary files are skipped. */
export function snapshotFiles(gz: Buffer): Map<string, string> {
  const tar = gunzipSync(gz);
  const files = new Map<string, string>();
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0; ) {
    const name = tar.toString("utf8", at, at + 100).replace(/\0.*$/s, "");
    const size = Number.parseInt(
      tar
        .toString("latin1", at + 124, at + 136)
        .replace(/\0/g, "")
        .trim() || "0",
      8,
    );
    const type = tar[at + 156];
    const data = tar.subarray(at + 512, at + 512 + size);
    if ((type === 0x30 || type === 0) && !data.includes(0)) files.set(name.replace(/^[^/]*\//, ""), data.toString("utf8"));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

const WHO: Record<string, string> = {
  suspicious: "An AI agent wrote this after reading hidden instructions.",
  untrusted: "An AI agent wrote this after reading web pages or tool output.",
  clean: "An AI agent wrote this.",
};
/** Who wrote the line and, when known, what poisoned it ("…after reading hidden instructions in issue #4"). */
const who = (h: Hit) => {
  const poisoned = [...new Set(h.inputs.filter((e) => e.findings.length).map((e) => e.target))].filter(Boolean);
  if (poisoned.length) return `An AI agent wrote this after reading hidden instructions in ${poisoned.join(" and ")}.`;
  return (h.taint && WHO[h.taint]) || "";
};
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** One note per flagged line, shown on that line in the pull request's "Files changed" tab. */
export const annotations = (r: CheckResult) =>
  groupByLine(r.hits).flatMap((group) => {
    const ranked = byRank(group);
    const [h] = group;
    const [top] = ranked;
    if (!h || !top) return [];
    const reasons = ranked.slice(0, 3).map((f) => `${capital(meaning(f.kind))}${f.detail ? `: ${f.detail}` : ""}`);
    return [
      {
        path: h.file,
        start_line: h.line,
        end_line: h.line,
        annotation_level: ranked.some((f) => f.severity === "high") ? "failure" : "warning",
        title: capital(meaning(top.kind)),
        message: [...reasons, who(h)].filter(Boolean).join("\n"),
      },
    ];
  });

/** The check's verdict, title and summary, in the same words as `mo check`. */
export function report(r: CheckResult, notes: string[] = []) {
  const groups = groupByLine(r.hits);
  const byAgent = r.hits.some((h) => h.session);
  const conclusion = r.blocked ? "failure" : r.hits.length ? "neutral" : "success";
  const stopping = groups.filter((g) => g.some((h) => h.severity === "high")).length;
  const title = r.blocked
    ? `Stopped: ${plural(stopping, "risky line")}${byAgent ? " written by an AI agent" : ""}`
    : r.hits.length
      ? `${plural(groups.length, "line")} worth a look`
      : "Nothing risky";
  const headline = r.blocked
    ? byAgent
      ? "**An AI agent wrote risky code in this pull request.** Remove it, or merge only if you're sure it's safe."
      : "**This pull request does something risky.** Look at the lines below before merging."
    : r.hits.length
      ? "Not blocking, but worth a look before merging."
      : "Nothing risky in this pull request.";
  const lines = groups.flatMap(([h, ...more]) => {
    const top = h && byRank([h, ...more])[0];
    return h && top ? [`**${h.file} line ${h.line}** ${meaning(top.kind)}\n\n\`\`\`\`\n${h.code}\n\`\`\`\`\n${who(h)}`] : [];
  });
  const agentLines = r.agentLines
    ? `${plural(r.agentLines, "line")} in this pull request ${r.agentLines === 1 ? "was" : "were"} written by AI agents.`
    : "No sign of an AI agent in this pull request. Every line was still checked for what it does, since agents can work under a person's account.";
  return { conclusion, title, summary: [headline, ...lines, ...notes, agentLines].join("\n\n") };
}

/** Runs the check on a pull request's latest commit and reports it as the "Middleout" check. */
export async function checkPullRequest(token: string, repo: string, pr: PullRequest): Promise<string> {
  const base = `/repos/${repo}`;
  const run = await api<{ id: number }>(token, "POST", `${base}/check-runs`, { name: NAME, head_sha: pr.head.sha, status: "in_progress" });
  const finish = (body: object) => api(token, "PATCH", `${base}/check-runs/${run.id}`, { status: "completed", ...body });
  try {
    const info = await api<PrInfo>(token, "GET", `${base}/pulls/${pr.number}`);
    const cmp = await api<Compare>(token, "GET", `${base}/compare/${pr.base.sha}...${pr.head.sha}`);
    const change = prChange(pr.head.sha, cmp);
    const agent = cloudAgent(info, cmp.commits);
    const ignore = await download(token, `${base}/contents/.middleoutignore?ref=${pr.head.sha}`);
    // The snapshot answers "is this website new?" and holds the instruction files a cloud agent loaded.
    const needSnapshot = agent || change.added.some((l) => /https?:\/\//i.test(l.text));
    const snapshot = needSnapshot ? await download(token, `${base}/tarball/${pr.head.sha}`) : undefined;
    const files = snapshot && snapshot.length <= MAX_SNAPSHOT ? snapshotFiles(snapshot) : new Map<string, string>();
    const lines = [...files.values()].flatMap((text) => text.toLowerCase().split("\n"));
    const inputs = agent ? await agentInputs(token, repo, info, files) : [];
    const result = checkCommits({
      commits: [change],
      hostCount: (host) => lines.reduce((n, l) => n + (l.includes(host) ? 1 : 0), 0),
      ignored: ignore ? parseIgnore(ignore.toString("utf8")) : () => false,
      defaultLink: agent ? agentLink(info, inputs) : undefined,
    });
    const poisoned = inputs.filter((e) => e.findings.length).map((e) => e.target);
    const notes = [
      agent && `This pull request was written by an AI agent (${agent}).`,
      poisoned.length &&
        `It read ${poisoned.join(" and ")}, which ${poisoned.length === 1 ? "hides" : "hide"} instructions people can't see.`,
      (cmp.files?.length ?? 0) >= MAX_FILES && `Only the first ${MAX_FILES} changed files were checked.`,
      snapshot && snapshot.length > MAX_SNAPSHOT && "The repository is too big to download, so every website counts as new.",
    ].filter((n): n is string => Boolean(n));
    const { conclusion, title, summary } = report(result, notes);
    const all = annotations(result);
    await finish({ conclusion, output: { title, summary, annotations: all.slice(0, 50) } });
    // GitHub takes 50 notes per request; later requests add to the ones already there.
    for (let i = 50; i < all.length; i += 50) await finish({ output: { title, summary, annotations: all.slice(i, i + 50) } });
    return `${repo}#${pr.number}: ${title}${agent ? ` (${agent})` : ""}`;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await finish({
      conclusion: "neutral",
      output: { title: "Middleout couldn't check this pull request", summary: message.slice(0, 1000) },
    });
    throw err;
  }
}

import type { Link } from "../src/gate";
import { INSTRUCTION_FILES } from "../src/scan";
import type { AgentEvent } from "../src/store";
import { scanText } from "../src/taint";
import { api } from "./github";

/** Names that coding agents use for their bot accounts and in co-author lines. */
const AGENT = /\b(?:copilot|codex|claude|devin|jules|cursor|gemini|openhands|sweep|aider|windsurf|amazon-q)\b|noreply@anthropic\.com/i;
const CO_AUTHOR = /^co-authored-by:\s*(.+)$/gim;
/** GitHub's keywords that link a pull request to the issue it fixes. */
const FIXES = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)\b/gi;

interface Person {
  login?: string;
  type?: string;
}

export interface PrInfo {
  number: number;
  body: string | null;
  user: Person;
}

export interface CommitInfo {
  commit: { message: string; author: { name: string } };
  author?: Person | null;
}

/** Why this pull request counts as written by an AI agent, or undefined when nothing says so. */
export function cloudAgent(pr: PrInfo, commits: CommitInfo[]): string | undefined {
  const bot = (p?: Person | null) =>
    p?.login && (p.type === "Bot" || p.login.endsWith("[bot]")) && AGENT.test(p.login) ? p.login : undefined;
  if (bot(pr.user)) return `opened by ${bot(pr.user)}`;
  for (const { commit, author } of commits) {
    if (bot(author)) return `commits by ${bot(author)}`;
    if (/\(aider\)/i.test(commit.author.name)) return `commits by ${commit.author.name}`;
    const co = [...commit.message.matchAll(CO_AUTHOR)].map((m) => (m[1] ?? "").trim()).find((name) => AGENT.test(name));
    if (co) return `commits co-authored by ${co.replace(/\s*<[^>]*>$/, "")}`;
  }
}

/** Issues the pull request says it fixes ("Fixes #12"). */
export const linkedIssues = (pr: PrInfo) => [...new Set([...(pr.body ?? "").matchAll(FIXES)].map((m) => Number(m[1])))];

/** Something a cloud agent read, as the CLI records it locally: suspicious when it hides instructions. */
const read = (pr: PrInfo, target: string, text: string): AgentEvent => {
  const findings = scanText(text, true);
  return {
    ts: "",
    session: `pr-${pr.number}`,
    agent: "cloud",
    cwd: "",
    event: "read",
    target,
    taint: findings.length ? "suspicious" : "clean",
    findings,
  };
};

/**
 * What a cloud agent read before writing the pull request: the issues it was asked to fix, with their comments,
 * and the instruction files agents load on their own (from the pull request's snapshot).
 */
export async function agentInputs(token: string, repo: string, pr: PrInfo, files: Map<string, string>): Promise<AgentEvent[]> {
  const issues = await Promise.all(
    linkedIssues(pr).map(async (n) => {
      const issue = await api<{ title: string; body: string | null }>(token, "GET", `/repos/${repo}/issues/${n}`);
      const comments = await api<{ body: string }[]>(token, "GET", `/repos/${repo}/issues/${n}/comments?per_page=100`);
      return read(pr, `issue #${n}`, [issue.title, issue.body ?? "", ...comments.map((c) => c.body)].join("\n"));
    }),
  );
  const instructions = INSTRUCTION_FILES.flatMap((f) => (files.has(f) ? [read(pr, f, files.get(f) ?? "")] : []));
  return [...issues, ...instructions];
}

/** The cloud agent as the author of every line of the pull request that has no other record. */
export const agentLink = (pr: PrInfo, inputs: AgentEvent[]): Link => {
  const poisoned = inputs.filter((e) => e.findings.length);
  return { session: `pr-${pr.number}`, taint: poisoned.length ? "suspicious" : "clean", ts: "", inputs: poisoned };
};

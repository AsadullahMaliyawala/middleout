import { type Finding, scanText } from "../src/taint";
import { byRank, meaning } from "../src/ui";
import { api } from "./github";

export const LABEL = "hidden-instructions";
const MARKER = "<!-- middleout:";

/**
 * The warning comment. It says where and what, but never repeats the hidden words: an AI agent reading the
 * thread later would otherwise get the instruction in plain view.
 */
export function warning(findings: Finding[], where: string, id: string): string {
  const lines = [...new Map(byRank(findings).map((f) => [`${f.line}:${f.kind}`, f])).values()].slice(0, 8);
  return [
    `${MARKER}${id} -->`,
    `**Middleout: this ${where} contains text people can't see, but AI agents can read.**`,
    "",
    ...lines.map((f) => `- Line ${f.line} ${meaning(f.kind)}`),
    "",
    `Don't give this ${where} to an AI agent until that text is removed. To see it, copy the text into a file and run \`npx @middleout/cli reveal <file>\`.`,
  ].join("\n");
}

interface Item {
  number: number;
  title: string;
  body: string | null;
  labels?: { name: string }[];
}

interface Payload {
  action: string;
  installation?: { id: number };
  repository: { full_name: string };
  issue?: Item;
  pull_request?: Item;
  comment?: { id: number; body: string };
}

/** The text an event brings in, and where to answer: issues, issue comments and pull request descriptions. */
function textOf(event: string, p: Payload) {
  if (!["opened", "edited", "created", "reopened"].includes(p.action)) return;
  if (event === "issue_comment" && p.issue && p.comment) {
    return { number: p.issue.number, text: p.comment.body, where: "comment", id: `comment-${p.comment.id}`, labelled: false };
  }
  const item = event === "issues" ? p.issue : event === "pull_request" ? p.pull_request : undefined;
  if (!item) return;
  const where = event === "issues" ? "issue" : "pull request description";
  const labelled = item.labels?.some((l) => l.name === LABEL) ?? false;
  return { number: item.number, text: `${item.title}\n${item.body ?? ""}`, where, id: `${event}-${item.number}`, labelled };
}

/**
 * Labels and warns when an issue, comment or pull request description hides text aimed at AI agents, and
 * takes the label off again once an edit removes it. Returns a line for the server log, or nothing.
 */
export async function guardText(event: string, p: Payload, getToken: () => Promise<string>): Promise<string | undefined> {
  const found = textOf(event, p);
  if (!found || found.text.includes(MARKER)) return; // nothing to check, or our own comment
  const findings = scanText(found.text, true);
  if (!findings.length && !found.labelled) return;
  const token = await getToken();
  const issue = `/repos/${p.repository.full_name}/issues/${found.number}`;
  const comments = await api<{ id: number; body: string }[]>(token, "GET", `${issue}/comments?per_page=100`);
  const mine = comments.find((c) => c.body.startsWith(`${MARKER}${found.id} -->`));
  const say = (body: string) =>
    mine
      ? api(token, "PATCH", `/repos/${p.repository.full_name}/issues/comments/${mine.id}`, { body })
      : api(token, "POST", `${issue}/comments`, { body });
  if (!findings.length) {
    await api(token, "DELETE", `${issue}/labels/${LABEL}`);
    if (mine) await say(`${MARKER}${found.id} -->\n**Middleout:** the hidden text in this ${found.where} was removed.`);
    return `${p.repository.full_name}#${found.number}: hidden text removed`;
  }
  await api(token, "POST", `${issue}/labels`, { labels: [LABEL] });
  await say(warning(findings, found.where, found.id));
  return `${p.repository.full_name}#${found.number}: ${findings.length} finding(s) in the ${found.where}`;
}

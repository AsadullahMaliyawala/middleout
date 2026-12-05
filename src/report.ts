import { type CheckResult, groupByLine, type Hit } from "./gate";
import type { Finding } from "./taint";
import { byRank, meaning, plural } from "./ui";
import { esc } from "./util";

const reason = (f: Pick<Finding, "kind" | "detail" | "severity">) =>
  `<li class="${f.severity}">${esc(meaning(f.kind))}${f.detail ? `: <code>${esc(f.detail)}</code>` : ""}</li>`;

/** One changed line: the code, why it was flagged, and what the agent read before writing it. */
const trail = (group: Hit[]) => {
  const [h] = group;
  if (!h) return "";
  const severity = group.some((g) => g.severity === "high") ? "high" : "medium";
  const inputs = h.inputs
    .map((e) => `<li><b>${esc(e.target ?? e.tool ?? e.event)}</b><ul>${byRank(e.findings).map(reason).join("")}</ul></li>`)
    .join("");
  return `
<article class="${severity}">
  <header><b>${esc(h.file)}, line ${h.line}</b><small>commit ${h.commit.slice(0, 8)}</small></header>
  <pre>${esc(h.code)}</pre>
  <ul>${byRank(group).map(reason).join("")}</ul>
  ${inputs ? `<p>Your AI agent wrote this after reading:</p><ol>${inputs}</ol>` : h.session ? "<p>Written by your AI agent.</p>" : ""}
</article>`;
};

/** A self-contained HTML report of a check, safe to share (no scripts, no external files). */
export const renderHtml = (r: CheckResult): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Middleout report</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--fg:#14213d;--muted:#5b6577;--high:#c0392b;--medium:#b7791f;--line:#dde2ea}
@media (prefers-color-scheme:dark){:root{--bg:#0f1722;--card:#172131;--fg:#e8eef7;--muted:#93a1b5;--high:#ff7a6b;--medium:#f0b44c;--line:#2a3648}}
body{margin:0;padding:32px max(16px,5vw);background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
h1{margin:0 0 4px}.sum,small,p{color:var(--muted)}.sum{margin:0 0 24px}
article{background:var(--card);border:1px solid var(--line);border-left:5px solid var(--medium);border-radius:10px;padding:16px;margin:0 0 16px}
article.high{border-left-color:var(--high)}header{display:flex;gap:12px;align-items:baseline}
li::first-letter{text-transform:uppercase}li.high{color:var(--high)}li.medium{color:var(--medium)}code{font:13px ui-monospace,monospace}
pre{background:var(--bg);padding:10px;border-radius:6px;overflow-x:auto}ul,ol{margin:8px 0;padding-left:20px}
</style></head><body>
<h1>${r.blocked ? "Push stopped" : r.hits.length ? "Worth a look" : "All clear"}</h1>
<p class="sum">${plural(r.commits, "commit")} checked · ${plural(r.agentLines, "line")} written by AI agents</p>
${groupByLine(r.hits).map(trail).join("")}
</body></html>
`;

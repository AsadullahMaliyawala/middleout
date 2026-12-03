import { type CheckResult, groupByLine, type Hit } from "./gate";
import { esc } from "./util";

/** One changed line as a trail: what the agent read, then the line it wrote and why it was flagged. */
const trail = (group: Hit[]) => {
  const [h] = group;
  if (!h) return "";
  const severity = group.some((g) => g.severity === "high") ? "high" : "medium";
  const inputs = h.inputs
    .map(
      (e) =>
        `<li><b>${esc(e.tool ?? e.event)}</b> ${esc(e.target ?? "")}${e.findings.map((f) => `<div class="finding">${esc(f.kind)}: ${esc(f.detail)}</div>`).join("")}</li>`,
    )
    .join("");
  return `
<article class="${severity}">
  <header><b>${esc(h.file)}:${h.line}</b>${group.map((g) => `<span class="pill">${esc(g.kind)}</span>`).join("")}
    <small>commit ${h.commit.slice(0, 8)}${h.session ? ` · session ${esc(h.session.slice(0, 8))} (${h.taint})` : ""}</small></header>
  ${inputs ? `<ol>${inputs}</ol><p class="arrow">then wrote</p>` : ""}
  <pre>${esc(h.code)}</pre>
  <p class="detail">${group.map((g) => esc(g.detail)).join(" · ")}</p>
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
h1{margin:0 0 4px}.sum{color:var(--muted);margin:0 0 24px}
article{background:var(--card);border:1px solid var(--line);border-left:5px solid var(--medium);border-radius:10px;padding:16px;margin:0 0 16px}
article.high{border-left-color:var(--high)}header{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.pill{font:12px ui-monospace,monospace;padding:2px 8px;border-radius:99px;border:1px solid var(--line)}
small,.detail,.arrow{color:var(--muted)}.finding{font:13px ui-monospace,monospace;color:var(--high)}
pre{background:var(--bg);padding:10px;border-radius:6px;overflow-x:auto}ol{margin:12px 0 0;padding-left:20px}
</style></head><body>
<h1>${r.blocked ? "Push held" : r.hits.length ? "Review suggested" : "All clear"}</h1>
<p class="sum">${r.commits} commit(s) · ${r.agentLines} line(s) written by AI agents · ${r.hits.length} finding(s)</p>
${groupByLine(r.hits).map(trail).join("")}
</body></html>
`;

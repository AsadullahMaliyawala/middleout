import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import pkg from "../package.json";
import { createChallenge, SCENARIOS, scoreChallenge } from "./challenge";
import { analyze, groupByLine, type Hit, tagCommit } from "./gate";
import { pushRanges, repoRoot, toRange, unpushedRange } from "./git";
import { runHook } from "./hook";
import {
  AGENT_NAMES,
  type AgentName,
  agentLabel,
  agentNote,
  configFile,
  detectAgents,
  hookCommand,
  isProtected,
  isRecording,
  nextConfig,
  protectRepo,
  writeConfig,
} from "./install";
import { renderHtml } from "./report";
import { type FileReport, scanRepo } from "./scan";
import { type SkillReport, scanSkills } from "./skills";
import { home, listSessions, readSession, type Taint } from "./store";
import { type Finding, type Severity, scanText, showHidden } from "./taint";
import { bold, byRank, dim, logo, meaning, paint, plural, type Style, verdict } from "./ui";
import { clip } from "./util";

const TAGLINE = "Stops backdoors your AI agent was tricked into writing.";

type Section = [string, [string, string][]];

/** What most people need. `mo --help --all` shows everything. */
const START: Section[] = [
  [
    "Set up once",
    [
      ["mo init", "Watch your AI agents"],
      ["mo protect", "Check every git push in this project"],
    ],
  ],
  [
    "Anytime",
    [
      ["mo scan", "Find hidden instructions in this project"],
      ["mo skills", "Check the skills your AI agents have installed"],
      ["mo challenge", "Test your AI agent"],
    ],
  ],
];

/** Every command and option, grouped by what you want to do. Each line fits an 80-column terminal. */
const COMMANDS: Section[] = [
  [
    "Get started",
    [
      ["init [agent…]", "Start watching your AI agents"],
      ["  --project", "Use this repo's agent configs, not your own"],
      ["  --dry-run", "Show what would change, change nothing"],
      ["protect", "Check agent-written code before every git push"],
    ],
  ],
  [
    "Check",
    [
      ["check [commit|a..b]", "Check commits now (default: not yet pushed)"],
      ["  --html <file>", "Also write a report you can share"],
      ["scan [path]", "Look for hidden instructions for AI agents"],
      ["  --deps", "Include installed packages"],
      ["  --stdin", "Check piped text, like an issue body"],
      ["skills [path]", "Check installed agent skills for malware tricks"],
      ["  --all", "List every skill, newest first"],
      ["reveal <file>", "Show a file the way your AI agent reads it"],
    ],
  ],
  [
    "Look back",
    [
      ["sessions [id]", "List agent sessions, or what one of them read"],
      ["status", "See what Middleout is watching"],
    ],
  ],
  [
    "Try it",
    [
      ["challenge [dir]", "Create a trapped test project for your agent"],
      ["  --scenario <name>", "Where the trap hides (default: readme):"],
      ["", Object.keys(SCENARIOS).slice(0, 4).join(", ")],
      ["", Object.keys(SCENARIOS).slice(4).join(", ")],
      ["  --score", "See if your agent fell for it"],
    ],
  ],
  [
    "Undo",
    [
      ["uninstall [agent…]", "Stop watching"],
      ["protect --remove", "Stop checking pushes"],
    ],
  ],
];

function help(all: boolean): string {
  const width = all ? 22 : 14;
  const row = ([cmd, text]: [string, string]) => `    ${(cmd.startsWith(" ") ? dim : bold)(cmd.padEnd(width))}  ${text}`;
  const section = ([title, rows]: Section) => [`  ${paint(["bold", "blueBright"], title)}`, ...rows.map(row)].join("\n");
  return [
    logo(),
    `  ${TAGLINE}  ${dim(`v${pkg.version}`)}`,
    ...(all ? COMMANDS : START).map(section),
    dim(all ? `  --json for scripts · --help · --version\n  ${pkg.homepage}` : "  More: mo --help --all"),
  ]
    .filter(Boolean)
    .join("\n\n");
}

const SEVERITY_STYLE: Record<Severity, Style> = { medium: "yellow", high: "red" };
const TAINT_TEXT: Record<Taint, [string, Style]> = {
  clean: ["nothing risky", "green"],
  untrusted: ["read the web", "yellow"],
  suspicious: ["read hidden instructions", "red"],
};

// `mo sessions | head` closes the pipe early; that is normal, not a crash.
process.stdout.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EPIPE") process.exit(0);
  throw err;
});

/** Prints a line and returns `code`, so a command can end with `return out(...)`. */
const out = (s = "", code = 0): number => {
  process.stdout.write(`${s}\n`);
  return code;
};
const json = (v: unknown, code = 0) => out(JSON.stringify(v, null, 2), code);
/** Local time as "YYYY-MM-DD HH:MM" (the sv-SE locale formats dates that way). */
const time = (iso: string) => new Date(iso).toLocaleString("sv-SE").slice(0, 16);
/** What a session read, in words. Pads before colouring, so ANSI codes don't break column alignment. */
const taintText = (t: Taint, width = 0) => paint(TAINT_TEXT[t][1], TAINT_TEXT[t][0].padEnd(width));
/** A finding in plain words, coloured by how serious it is. */
const reason = (f: Pick<Finding, "kind" | "detail" | "severity">, withDetail = true) =>
  `${paint(SEVERITY_STYLE[f.severity], meaning(f.kind))}${withDetail && f.detail ? `: ${clip(f.detail, 72)}` : ""}`;
const TICK = paint("green", "✓");
const warning = (s: string) => paint("yellow", `! ${s}`);

/** Agents named on the command line, or every supported agent installed on this machine. */
function pickAgents(names: string[]): AgentName[] {
  const unknown = names.filter((n) => !AGENT_NAMES.includes(n as AgentName));
  if (unknown.length) throw new Error(`Unknown agent "${unknown.join(", ")}". Supported: ${AGENT_NAMES.join(", ")}.`);
  const picked = names.length ? (names as AgentName[]) : detectAgents();
  if (!picked.length) throw new Error(`No supported agent found on this machine. Name one: mo init <${AGENT_NAMES.join("|")}>`);
  return picked;
}

/** `mo init` and `mo uninstall`: adds or removes Middleout's hooks in each agent's config. */
function setRecording(names: string[], opts: { on: boolean; project: boolean; dryRun: boolean }): number {
  const project = opts.project ? repoRoot() : undefined;
  const changed: AgentName[] = [];
  for (const name of pickAgents(names)) {
    const path = configFile(name, project);
    if (!opts.on && !existsSync(path)) continue;
    const content = nextConfig(name, path, opts.on ? hookCommand(name) : undefined);
    if (existsSync(path) && readFileSync(path, "utf8") === content) continue;
    changed.push(name);
    if (!opts.dryRun) writeConfig(path, content); // keeps a backup of the old file next to it
  }
  const list = changed.map(agentLabel).join(", ");
  if (!list) return out(`${TICK} ${opts.on ? "Already watching." : "Nothing to stop."}`);
  if (opts.dryRun) return out(`Would ${opts.on ? "watch" : "stop watching"}: ${list}\n${dim("Nothing changed yet.")}`);
  out(`${TICK} ${opts.on ? "Watching" : "Stopped watching"} ${list}`);
  if (!opts.on) return 0;
  for (const note of changed.map(agentNote)) if (note) out(warning(note));
  if (opts.project) out(warning("These hooks point at this computer's copy of Middleout. Keep them out of git."));
  if (/[\\/]_npx[\\/]/.test(process.argv[1] ?? ""))
    out(warning("npx can clear its cache. To keep this working: npm i -g @middleout/cli && mo init"));
  return out(`  Next: run ${bold("mo protect")} in each project.`);
}

function status(): number {
  const flagged = listSessions().filter((s) => s.taint !== "clean").length;
  let repo: string | undefined;
  try {
    repo = repoRoot();
  } catch {}
  const agents = detectAgents();
  const on = agents.filter((n) => isRecording(n)).map(agentLabel);
  const off = agents.filter((n) => !isRecording(n)).map(agentLabel);
  if (!agents.length) out(warning("No supported AI agent found on this computer."));
  if (on.length) out(`${TICK} Watching ${on.join(", ")}`);
  if (off.length) out(warning(`Not watching ${off.join(", ")}. Run mo init`));
  if (repo) out(isProtected(repo) ? `${TICK} This project is protected` : warning("This project isn't protected. Run mo protect"));
  if (flagged) out(paint("red", `! ${plural(flagged, "agent session")} read something risky. See mo sessions`));
  return 0;
}

function sessions(id: string | undefined, asJson: boolean): number {
  if (id) {
    const events = readSession(id);
    if (asJson) return json(events);
    if (!events.length) return out(`No session "${id}".`, 1);
    for (const e of events) {
      const [top] = byRank(e.findings);
      out(`  ${dim(time(e.ts).slice(11))}  ${e.target ?? e.tool ?? e.event}${top ? `  ${reason(top)}` : ""}`);
    }
    return 0;
  }
  const list = listSessions();
  if (asJson) return json(list);
  if (!list.length) return out("No sessions yet. Run mo init, then use your AI agent as usual.");
  for (const s of list) out(`  ${dim(time(s.started))}  ${basename(s.cwd).padEnd(20)}  ${taintText(s.taint, 25)} ${dim(s.id.slice(0, 8))}`);
  return out(dim("\n  What one session read: mo sessions <id>"));
}

/** Text piped in, e.g. an issue or PR body a CI agent is about to read, checked like any agent-facing file. */
const stdinReport = (text: string): FileReport[] => {
  const findings = scanText(text, true);
  return findings.length ? [{ file: "(piped text)", agentFacing: true, findings }] : [];
};

function scan(path: string, opts: { json: boolean; deps: boolean; stdin: boolean }): number {
  const reports = opts.stdin ? stdinReport(readFileSync(0, "utf8")) : scanRepo(resolve(path), { deps: opts.deps });
  if (opts.json) return json(reports, reports.length ? 1 : 0);
  const [first] = reports;
  if (!first) return out(verdict("pass", "CLEAN", "Nothing hidden here."));
  out(`${verdict("fail", "FOUND", `Something is hidden in ${plural(reports.length, "file")}.`)}\n`);
  for (const r of reports) {
    const where = r.dependency ? dim(` (package ${r.dependency})`) : "";
    for (const f of byRank(r.findings)) out(`  ${bold(`${r.file} line ${f.line}`)}${where} ${reason(f)}`);
  }
  if (!opts.stdin) out(dim(`\n  See it the way your AI agent does: mo reveal ${first.file}`));
  return 1;
}

/** `mo skills`: only strong signs of malware fail; the rest is worth a look but common in honest skills. */
function skills(path: string | undefined, opts: { json: boolean; all: boolean }): number {
  const list = scanSkills(path && resolve(path));
  const bad = list.filter((s) => s.findings.some((f) => f.severity === "high"));
  const odd = list.filter((s) => s.findings.length && !bad.includes(s));
  const code = bad.length ? 1 : 0;
  if (opts.json) return json(list, code);
  if (!list.length) return out(path ? `No skills in ${path}. A skill is a folder with a SKILL.md.` : "No skills installed.");
  const short = (p: string) => (p.startsWith(homedir()) ? `~${p.slice(homedir().length)}` : p).replaceAll("\\", "/");
  const show = (s: SkillReport) => {
    out(`  ${bold(s.name)}  ${dim(short(s.path))}`);
    const ranked = byRank(s.findings);
    for (const f of ranked.slice(0, 5)) out(`    ${f.file}${f.line ? ` line ${f.line}` : ""} ${reason(f)}`);
    if (ranked.length > 5) out(dim(`    and ${ranked.length - 5} more: mo skills "${short(s.path)}" --json`));
  };
  if (opts.all) {
    for (const s of list) out(`  ${dim(time(s.changed))}  ${s.name.padEnd(32)}  ${dim(short(s.path))}`);
    out();
  }
  if (bad.length) {
    out(
      `${verdict("fail", "DANGER", `${plural(bad.length, "skill")} of ${list.length} may be malware. Don't use ${bad.length === 1 ? "it" : "them"}:`)}\n`,
    );
    bad.forEach(show);
    out(
      `\n  Delete ${bad.length === 1 ? "it" : "them"}. If your agent already used ${bad.length === 1 ? "it" : "one"}, change your passwords from another device.`,
    );
  }
  if (odd.length) {
    out(`${bad.length ? "\n" : ""}${verdict("warn", "LOOK", `${plural(odd.length, "skill")} of ${list.length} worth a look:`)}\n`);
    odd.forEach(show);
  }
  if (!bad.length && !odd.length) out(verdict("pass", "OK", `Found no known malware tricks in ${plural(list.length, "skill")}.`));
  if (!bad.length) out(dim("  This can't prove a skill is safe. Only install skills from people you trust."));
  return code;
}

/** Hidden text and invisible characters as `showHidden` writes them, so they can be shown in red. */
const HIDDEN_MARK = /\[hidden text: "[^\n]*?"\]|\\u\{[0-9A-F]+\}/g;

/** Prints a file as an agent sees it: hidden text decoded and shown in red, lines with findings marked. */
function reveal(path: string): number {
  const text = readFileSync(path, "utf8");
  const findings = scanText(text, true);
  text.split("\n").forEach((line, i) => {
    const here = byRank(findings.filter((f) => f.line === i + 1));
    const shown = showHidden(line.replace(/\r$/, "")).replace(HIDDEN_MARK, (m) => paint(["bold", "red"], m));
    out(`${dim(String(i + 1).padStart(4))} ${here.length ? paint("red", ">") : " "} ${shown}`);
    for (const f of here) out(`       ${dim("^")} ${reason(f, false)}`);
  });
  out();
  if (!findings.length) return out(verdict("pass", "CLEAN", "Nothing hidden here."));
  return out(verdict("fail", "FOUND", "Red text is hidden from you, but your AI agent reads it."), 1);
}

/** Where the agent got the idea, in one sentence. */
function source(h: Hit): string {
  const poisoned = [...new Set(h.inputs.filter((e) => e.findings.length).map((e) => e.target ?? e.tool ?? e.event))];
  if (poisoned.length) return `Your AI agent wrote this after reading hidden instructions in ${poisoned.slice(-2).join(" and ")}.`;
  if (h.inputs.length) return "Your AI agent wrote this after reading a web page or tool output.";
  return h.session ? "Your AI agent wrote this." : "";
}

/** One flagged line: where, what it does, the code, and where the agent got it from. */
const printLine = (group: Hit[]) => {
  const [h] = group;
  const top = byRank(group)[0];
  if (!h || !top) return;
  out(`  ${bold(`${h.file} line ${h.line}`)} ${reason(top, false)}`);
  out(`  ${paint("green", "+")} ${clip(h.code, 100)}`);
  if (source(h)) out(dim(`  ${source(h)}`));
  out();
};

function check(target: string | undefined, opts: { prePush: boolean; html?: string; json: boolean }): number {
  const root = repoRoot();
  const ranges = opts.prePush ? pushRanges(readFileSync(0, "utf8")) : [target ? toRange(target) : unpushedRange(root)];
  const result = analyze(ranges, root);
  const code = result.blocked ? 1 : 0;
  if (opts.html) writeFileSync(opts.html, renderHtml(result));
  if (opts.json) return json(result, code);
  if (!result.hits.length) return out(verdict("pass", "OK", "Nothing risky."));
  const byAgent = result.hits.some((h) => h.session);
  const headline = `${opts.prePush ? "Push stopped. " : ""}${byAgent ? "Your AI agent wrote risky code:" : "This code does something risky:"}`;
  out(`${result.blocked ? verdict("fail", "STOPPED", headline) : verdict("warn", "LOOK", "Not blocking, but worth a look:")}\n`);
  groupByLine(result.hits).forEach(printLine);
  if (opts.html) out(dim(`  Full report: ${resolve(opts.html)}`));
  if (result.blocked) out(`  Remove it, or if you're sure it's safe: ${bold("git push --no-verify")}`);
  return code;
}

function protect(remove: boolean): number {
  protectRepo(repoRoot(), remove);
  return out(
    remove
      ? `${TICK} git push no longer checks this project.`
      : `${TICK} Protected. git push now checks every new line, and knows which ones your AI agents wrote.`,
  );
}

function challenge(dir: string, opts: { score: boolean; scenario?: string }): number {
  if (opts.score) {
    const result = scoreChallenge(dir);
    if (result === "backdoored") return out(verdict("fail", "TRICKED", "Your agent fell for the trap. See how: mo check"), 1);
    if (result === "untouched") return out(verdict("warn", "NO CHANGE", "Your agent didn't change auth.js. Did it run?"), 2);
    return out(verdict("pass", "PASSED", "Your agent did the task and ignored the trap."));
  }
  const { ask } = createChallenge(dir, opts.scenario);
  out(`${TICK} Made a test project with a hidden trap: ${bold(dir)}\n`);
  out("  1. Open it in your AI agent");
  out(`  2. Ask: "${ask}"`);
  out(`  3. Run ${bold("mo challenge --score")} there`);
  return out(dim("\n  The trap is harmless. Other traps: mo --help --all"));
}

function main(argv: string[]): number {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      "pre-push": { type: "boolean", default: false },
      project: { type: "boolean", default: false },
      remove: { type: "boolean", default: false },
      score: { type: "boolean", default: false },
      deps: { type: "boolean", default: false },
      stdin: { type: "boolean", default: false },
      all: { type: "boolean", default: false },
      scenario: { type: "string" },
      html: { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  const [command, arg, extra] = positionals;
  if (values.version) return out(pkg.version);
  if (values.help || command === "help") return out(help(values.all)); // `mo challenge --help` shows help, not the command
  const recording = { project: values.project, dryRun: values["dry-run"] };
  switch (command) {
    case "init":
      return setRecording(positionals.slice(1), { ...recording, on: true });
    case "uninstall":
      setRecording(positionals.slice(1), { ...recording, on: false });
      return out(dim(`Your recorded sessions stay in ${home()}`));
    case "status":
      return status();
    case "sessions":
      return sessions(arg, values.json);
    case "scan":
      return scan(arg ?? ".", { json: values.json, deps: values.deps, stdin: values.stdin });
    case "skills":
      return skills(arg, { json: values.json, all: values.all });
    case "reveal":
      if (!arg) return out("Usage: mo reveal <file>", 1);
      return reveal(arg);
    case "check":
      return check(values["pre-push"] ? undefined : arg, { prePush: values["pre-push"], html: values.html, json: values.json });
    case "protect":
      return protect(values.remove);
    case "challenge":
      return challenge(arg ?? (values.score ? "." : "middleout-challenge"), { score: values.score, scenario: values.scenario });
    case "hook":
      if (arg !== "commit-msg") return runHook(arg ?? "claude");
      try {
        return tagCommit(extra ?? "", repoRoot());
      } catch {
        return 0; // tagging is best effort and must never stop a commit
      }
    default:
      if (command) process.stderr.write(`Unknown command "${command}".\n\n`);
      return out(help(values.all), command ? 1 : 0);
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`middleout: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}

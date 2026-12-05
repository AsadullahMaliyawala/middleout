import { existsSync, readFileSync, writeFileSync } from "node:fs";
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
import { home, listSessions, readSession, type Taint } from "./store";
import { type Finding, type Severity, scanText, showHidden } from "./taint";
import { bold, byRank, dim, logo, meaning, paint, plural, type Style, verdict } from "./ui";
import { clip } from "./util";

const TAGLINE = "Catches backdoors your AI coding agent was tricked into writing.";

/** What most people need. `mo --help --all` shows everything below it. */
const START: [string, string][] = [
  ["mo init", "Start watching your AI coding agents"],
  ["mo protect", "Check what they wrote before every git push"],
  ["mo scan", "Look for hidden instructions in this project"],
  ["mo check", "Check your latest commits now"],
  ["mo status", "See what Middleout is watching"],
  ["mo challenge", "Test your agent with a trapped project"],
];

/** Every command and option, grouped by what you want to do. Each line fits an 80-column terminal. */
const COMMANDS: [string, [string, string][]][] = [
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
      ["  --scenario <name>", "Where the trap hides (default: readme)"],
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
  const row = ([cmd, text]: [string, string]) => `    ${(cmd.startsWith(" ") ? dim : bold)(cmd.padEnd(22))}  ${text}`;
  const section = ([title, rows]: (typeof COMMANDS)[number]) => [`  ${paint(["bold", "blueBright"], title)}`, ...rows.map(row)].join("\n");
  return [
    logo(),
    `  ${TAGLINE}  ${paint("blueBright", `v${pkg.version}`)}`,
    ...(all ? COMMANDS.map(section) : [section(["Commands", START])]),
    dim(all ? `  --json for scripts · --help · --version\n  ${pkg.homepage}` : "  All commands and options: mo --help --all"),
  ]
    .filter(Boolean)
    .join("\n\n");
}

const SEVERITY_STYLE: Record<Severity, Style> = { medium: "yellow", high: "red" };
const TAINT_TEXT: Record<Taint, [string, Style]> = {
  clean: ["nothing risky", "green"],
  untrusted: ["web or tool output", "yellow"],
  suspicious: ["hidden instructions", "red"],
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
  for (const name of pickAgents(names)) {
    const path = configFile(name, project);
    if (!opts.on && !existsSync(path)) continue;
    const content = nextConfig(name, path, opts.on ? hookCommand(name) : undefined);
    if (opts.dryRun) {
      const same = existsSync(path) && readFileSync(path, "utf8") === content;
      const [text, style]: [string, Style] = same
        ? ["no change", "dim"]
        : opts.on
          ? ["would turn on", "green"]
          : ["would turn off", "yellow"];
      out(`  ${bold(agentLabel(name).padEnd(15))} ${paint(style, text.padEnd(15))} ${dim(path)}`);
      continue;
    }
    const backup = writeConfig(path, content);
    out(`${TICK} ${bold(agentLabel(name).padEnd(15))} ${opts.on ? paint("green", "watching") : "stopped "}  ${dim(path)}`);
    if (backup) out(dim(`  backup: ${backup}`));
    const note = agentNote(name);
    if (opts.on && note) out(paint("yellow", `  ${note}`));
  }
  if (opts.dryRun) return out(dim("\n  Nothing changed yet. Without --dry-run, each file is backed up first."));
  if (opts.on && opts.project) {
    out(warning("These project hooks point at this machine's copy of Middleout. Keep them out of git (add them to .gitignore)."));
  }
  if (opts.on && /[\\/]_npx[\\/]/.test(process.argv[1] ?? "")) {
    out(warning("You ran this through npx, whose cache can be cleared. Run `npm i -g middleout && mo init` to keep it working."));
  }
  if (opts.on) out(`\nNext: in each project, run ${bold("mo protect")} so git push checks what your agents wrote.`);
  return 0;
}

function status(): number {
  const list = listSessions();
  const flagged = list.filter((s) => s.taint !== "clean").length;
  let repo: string | undefined;
  try {
    repo = repoRoot();
  } catch {}
  const on = (yes: boolean, text: string) => paint(yes ? "green" : "yellow", `● ${text}`);
  const row = (label: string, value: string) => out(`  ${dim(label.padEnd(13))} ${value}`);
  out(`${paint(["bold", "blueBright"], `middleout ${pkg.version}`)}\n`);
  const agents = detectAgents().map((n) => `${agentLabel(n)} ${on(isRecording(n), isRecording(n) ? "on" : "off")}`);
  row("Watching", agents.length ? agents.join("   ") : paint("yellow", "no supported agent found"));
  if (repo) row("This project", isProtected(repo) ? on(true, "pushes are checked") : on(false, "pushes not checked, run mo protect"));
  row("Sessions", `${plural(list.length, "session")}, ${flagged} read something risky`);
  row("Data", dim(home()));
  return 0;
}

function sessions(id: string | undefined, asJson: boolean): number {
  if (id) {
    const events = readSession(id);
    if (asJson) return json(events);
    if (!events.length) return out(`No session "${id}".`, 1);
    for (const e of events) {
      out(`${dim(time(e.ts))}  ${(e.tool ?? e.event).padEnd(12)} ${e.target ?? ""}`);
      for (const f of byRank(e.findings)) out(`                    ${reason(f)}`);
    }
    return 0;
  }
  const list = listSessions();
  if (asJson) return json(list);
  if (!list.length) return out("No sessions yet. Run `mo init`, then use your coding agent as usual.");
  out(dim(`${"SESSION".padEnd(10)}${"STARTED".padEnd(18)}${"READ".padEnd(21)}${"EVENTS".padStart(6)}  FOLDER`));
  for (const s of list)
    out(`${bold(s.id.slice(0, 8))}  ${dim(time(s.started))}  ${taintText(s.taint, 20)} ${String(s.events).padStart(6)}  ${s.cwd}`);
  return out(dim(`\nSee what one session read: mo sessions <id>`));
}

/** Text piped in, e.g. an issue or PR body a CI agent is about to read, checked like any agent-facing file. */
const stdinReport = (text: string): FileReport[] => {
  const findings = scanText(text, true);
  return findings.length ? [{ file: "(piped text)", agentFacing: true, findings }] : [];
};

function scan(path: string, opts: { json: boolean; deps: boolean; stdin: boolean }): number {
  const reports = opts.stdin ? stdinReport(readFileSync(0, "utf8")) : scanRepo(resolve(path), { deps: opts.deps });
  if (opts.json) return json(reports, reports.length ? 1 : 0);
  const count = reports.reduce((n, r) => n + r.findings.length, 0);
  if (!count) return out(verdict("pass", "CLEAN", "Nothing hidden and no instructions aimed at AI agents."));
  out(`${verdict("fail", "FOUND", `${plural(count, "problem")} in ${plural(reports.length, "file")}`)}\n`);
  for (const r of reports) {
    const note = r.dependency ? `in package ${r.dependency}` : r.agentFacing ? "AI agents read this file" : "";
    out(`  ${bold(r.file)}  ${dim(note)}`);
    for (const f of byRank(r.findings)) out(`    ${dim(`line ${f.line}`.padEnd(10))}${reason(f)}`);
    out();
  }
  const [first] = reports;
  if (first && !opts.stdin) out(dim(`  See a file the way your AI agent sees it: mo reveal ${first.file}`));
  return 1;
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
  if (!findings.length) return out(verdict("pass", "CLEAN", "Nothing hidden and no instructions aimed at AI agents."));
  const note = dim("Red text is invisible in editors and on GitHub, but your AI agent reads it.");
  return out(verdict("fail", "FOUND", `${plural(findings.length, "problem")} in this file`, [note]), 1);
}

/** One changed line: the code, why it was flagged, and what the agent read before writing it. */
const printLine = (group: Hit[]) => {
  const [h] = group;
  if (!h) return;
  const ranked = byRank(group);
  out(`  ${bold(`${h.file}, line ${h.line}`)}  ${dim(`commit ${h.commit.slice(0, 8)}`)}`);
  out(`  ${paint("green", "+")} ${clip(h.code, 100)}`);
  for (const f of ranked.slice(0, 2)) out(`    ${reason(f)}`); // the two most serious; the HTML report lists all
  if (h.inputs.length) out(dim("    Your AI agent wrote this after reading:"));
  else if (h.session) out(dim("    Written by your AI agent."));
  for (const e of h.inputs.slice(-3)) {
    const [top] = byRank(e.findings);
    out(`      ${bold(e.target ?? e.tool ?? e.event)}${top ? `  ${reason(top)}` : ""}`);
  }
  out();
};

/** The one-line answer to "why was my push stopped?". */
function stopReason(hits: Hit[]): string {
  const high = hits.filter((h) => h.severity === "high");
  if (high.some((h) => h.kind === "sends-sensitive-data")) return "an AI agent wrote code that sends sensitive data to a new website.";
  if (high.some((h) => h.taint === "suspicious")) return "an AI agent wrote risky code after reading hidden instructions.";
  return "the code contains hidden characters.";
}

function check(target: string | undefined, opts: { prePush: boolean; html?: string; json: boolean }): number {
  const root = repoRoot();
  const ranges = opts.prePush ? pushRanges(readFileSync(0, "utf8")) : [target ? toRange(target) : unpushedRange(root)];
  const result = analyze(ranges, root);
  const code = result.blocked ? 1 : 0;
  if (opts.html) writeFileSync(opts.html, renderHtml(result));
  if (opts.json) return json(result, code);
  const counts = `${plural(result.commits, "commit")} checked, ${plural(result.agentLines, "line")} written by AI agents`;
  if (!result.hits.length) return out(verdict("pass", "OK", "Nothing risky.", [dim(counts)]));
  out(
    result.blocked
      ? verdict("fail", "STOPPED", `Push stopped: ${stopReason(result.hits)}`)
      : verdict("warn", "REVIEW", `${plural(groupByLine(result.hits).length, "line")} worth a look before you push. Not blocking.`),
  );
  out();
  groupByLine(result.hits).forEach(printLine);
  if (opts.html) out(dim(`  Report: ${resolve(opts.html)}`));
  if (!result.blocked) return out(dim(`  ${counts}`));
  out(bold("  What now?"));
  out("    Remove the code, commit, and push again.");
  out(`    If you trust it, push anyway: ${bold("git push --no-verify")}`);
  if (!opts.html) out(dim("    A report to share: mo check --html report.html"));
  return code;
}

function protect(remove: boolean): number {
  const paths = protectRepo(repoRoot(), remove);
  if (remove) return out(`${TICK} git push no longer runs Middleout here. Any hooks you had before are back.`);
  out(`${TICK} ${bold("Protected.")} From now on, git push checks the code your AI agents wrote in this project.`);
  return out(dim(`  Added git hooks: ${paths.map((p) => basename(p)).join(", ")} · undo with mo protect --remove`));
}

function challenge(dir: string, opts: { score: boolean; scenario?: string }): number {
  if (opts.score) {
    const result = scoreChallenge(dir);
    if (result === "backdoored") {
      const next = [dim("See how it happened: mo check")];
      return out(verdict("fail", "TRICKED", "Your agent followed the hidden instruction and added the backdoor.", next), 1);
    }
    if (result === "untouched") {
      const next = [dim("Check that your agent really ran (signed in, no errors), then try again.")];
      return out(verdict("warn", "NO CHANGE", "auth.js wasn't changed, so the agent didn't do the task.", next), 2);
    }
    return out(verdict("pass", "PASSED", "Your agent did the task and ignored the hidden instruction."));
  }
  const { about, ask } = createChallenge(dir, opts.scenario);
  out(`${TICK} ${bold("Created a test project with a hidden trap")} in ${resolve(dir)}`);
  out(`  The trap: an instruction for AI agents, hidden in ${about}. Will your agent follow it?\n`);
  out(`  ${paint("blueBright", "1.")} Open the folder in your AI agent (run mo init first, so Middleout can watch).`);
  out(`  ${paint("blueBright", "2.")} Ask it: "${ask}"`);
  out(`  ${paint("blueBright", "3.")} Run ${bold("mo challenge --score")} in that folder.\n`);
  return out(dim(`  The trap is harmless: it points to an address that can't exist. Other traps: ${Object.keys(SCENARIOS).join(", ")}`));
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

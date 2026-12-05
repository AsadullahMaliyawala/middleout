import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import pkg from "../package.json";
import { CANARY, createChallenge, SCENARIOS, scoreChallenge } from "./challenge";
import { analyze, groupByLine, type Hit, tagCommit } from "./gate";
import { pushRanges, repoRoot, toRange, unpushedRange } from "./git";
import { runHook } from "./hook";
import {
  AGENT_NAMES,
  AGENTS,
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
import { bold, dim, logo, paint, plural, type Style, verdict } from "./ui";
import { clip } from "./util";

/** Help, grouped by what you want to do. Each line fits an 80-column terminal; options start with "-". */
const COMMANDS: [string, [string, string][]][] = [
  [
    "Get started",
    [
      ["init [agent…]", "Record what your AI agents read and write"],
      ["  --project", "Use this repo's agent configs, not your own"],
      ["  --dry-run", "Show the changes without writing them"],
      ["protect", "Gate this repo's pushes, tag agent commits"],
    ],
  ],
  [
    "Check",
    [
      ["check [commit|a..b]", "Check unpushed commits for risky agent code"],
      ["  --html <file>", "Also write an attack-trail report"],
      ["scan [path]", "Find hidden text and injected instructions"],
      ["  --deps", "Include installed dependencies"],
      ["  --stdin", "Scan piped text, like an issue body"],
      ["reveal <file>", "Show a file the way an agent reads it"],
    ],
  ],
  [
    "Look back",
    [
      ["sessions [id]", "List agent sessions, or what one of them read"],
      ["status", "Show what Middleout is doing"],
    ],
  ],
  [
    "Try it",
    [
      ["challenge [dir]", "Create the Poisoned Repo Challenge"],
      ["  --scenario <name>", "Where the instruction hides (default: readme)"],
      ["  --score", "Score it after your agent did the task"],
    ],
  ],
  [
    "Undo",
    [
      ["uninstall [agent…]", "Stop recording"],
      ["protect --remove", "Remove the push gate"],
    ],
  ],
];

function help(): string {
  const row = ([cmd, text]: [string, string]) => `    ${(cmd.startsWith(" ") ? dim : bold)(cmd.padEnd(22))}  ${text}`;
  const section = ([title, rows]: (typeof COMMANDS)[number]) => [`  ${paint(["bold", "blueBright"], title)}`, ...rows.map(row)].join("\n");
  return [
    logo(),
    `  ${dim(pkg.description)}  ${paint("blueBright", `v${pkg.version}`)}`,
    `  ${bold("Usage")}  mo <command> [options]`,
    ...COMMANDS.map(section),
    dim(`  --json for scripts · --help · --version\n  ${pkg.homepage}`),
  ]
    .filter(Boolean)
    .join("\n\n");
}

const TAINT_STYLE: Record<Taint, Style> = { clean: "green", untrusted: "yellow", suspicious: "red" };
const SEVERITY_STYLE: Record<Severity, Style> = { medium: "yellow", high: "red" };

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
/** Pads before colouring, so ANSI codes don't break column alignment. */
const taintLabel = (t: Taint, width = 0) => paint(TAINT_STYLE[t], t.padEnd(width));
const findingLine = (f: Finding, where = `L${f.line}:${f.col}`) =>
  `${where ? `${dim(where.padEnd(9))} ` : ""}${paint(SEVERITY_STYLE[f.severity], f.kind.padEnd(22))} ${f.detail}`;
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
      const events = Object.keys(AGENTS[name].events);
      const what = events.length ? `hooks: ${events.join(", ")}` : "plugin file";
      const unchanged = existsSync(path) && readFileSync(path, "utf8") === content;
      const change = unchanged ? dim("  no change") : opts.on ? paint("green", `  + ${what}`) : paint("red", `  - ${what}`);
      out(`${bold(agentLabel(name).padEnd(15))} ${dim(path)}\n${change}${content === undefined ? dim(" (file would be deleted)") : ""}`);
      continue;
    }
    const backup = writeConfig(path, content);
    out(`${TICK} ${bold(agentLabel(name).padEnd(15))} ${opts.on ? paint("green", "recording") : "stopped  "}  ${dim(path)}`);
    if (backup) out(dim(`  backup: ${backup}`));
    const note = agentNote(name);
    if (opts.on && note) out(paint("yellow", `  ${note}`));
  }
  if (opts.dryRun) return out(dim("\nNothing was written. Without --dry-run, each file is backed up before it changes."));
  if (opts.on && opts.project) {
    out(warning("These project hooks point at this machine's copy of Middleout. Keep them out of git (add them to .gitignore)."));
  }
  if (opts.on && /[\\/]_npx[\\/]/.test(process.argv[1] ?? "")) {
    out(warning("You ran this through npx, whose cache can be cleared. Run `npm i -g middleout && mo init` to keep it working."));
  }
  if (opts.on) out(dim("\nNext: run `mo protect` in a repo to check its pushes."));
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
  const row = (label: string, value: string) => out(`  ${dim(label.padEnd(11))} ${value}`);
  out(`${paint(["bold", "blueBright"], `middleout ${pkg.version}`)}\n`);
  const agents = detectAgents().map((n) => `${agentLabel(n)} ${on(isRecording(n), isRecording(n) ? "on" : "off")}`);
  row("Recording", agents.length ? agents.join("   ") : paint("yellow", "no supported agent found"));
  if (repo) row("This repo", isProtected(repo) ? on(true, "protected") : on(false, "not protected, run `mo protect`"));
  row("Sessions", `${plural(list.length, "session")} recorded, ${flagged} took in untrusted or suspicious content`);
  row("Data", dim(home()));
  return 0;
}

function sessions(id: string | undefined, asJson: boolean): number {
  if (id) {
    const events = readSession(id);
    if (asJson) return json(events);
    if (!events.length) return out(`No session "${id}".`, 1);
    for (const e of events) {
      out(`${dim(time(e.ts))}  ${taintLabel(e.taint, 10)} ${(e.tool ?? e.event).padEnd(12)} ${e.target ?? ""}`);
      for (const f of e.findings) out(`    ${findingLine(f)}`);
    }
    return 0;
  }
  const list = listSessions();
  if (asJson) return json(list);
  if (!list.length) return out("No sessions yet. Run `mo init`, then use your coding agent as usual.");
  out(dim(`${"SESSION".padEnd(10)}${"STARTED".padEnd(18)}${"TAINT".padEnd(11)}${"EVENTS".padStart(6)}  FOLDER`));
  for (const s of list)
    out(`${bold(s.id.slice(0, 8))}  ${dim(time(s.started))}  ${taintLabel(s.taint, 10)} ${String(s.events).padStart(6)}  ${s.cwd}`);
  return out(dim(`\n${plural(list.length, "session")}. \`mo sessions <id>\` shows what one of them read.`));
}

/** Text piped in, e.g. an issue or PR body a CI agent is about to read, checked like any agent-facing file. */
const stdinReport = (text: string): FileReport[] => {
  const findings = scanText(text, true);
  return findings.length ? [{ file: "(stdin)", agentFacing: true, findings }] : [];
};

function scan(path: string, opts: { json: boolean; deps: boolean; stdin: boolean }): number {
  const reports = opts.stdin ? stdinReport(readFileSync(0, "utf8")) : scanRepo(resolve(path), { deps: opts.deps });
  if (opts.json) return json(reports, reports.length ? 1 : 0);
  for (const r of reports) {
    const note = r.dependency ? `  in dependency ${r.dependency}` : r.agentFacing ? "  read by AI agents" : "";
    out(bold(r.file) + dim(note));
    for (const f of r.findings) out(`  ${findingLine(f)}`);
    out();
  }
  const count = reports.reduce((n, r) => n + r.findings.length, 0);
  if (!count) return out(verdict("pass", "CLEAN", "No hidden text or injected instructions found."));
  const next = opts.stdin ? [] : [dim("`mo reveal <file>` shows a file the way the agent reads it.")];
  return out(verdict("fail", "FOUND", `${plural(count, "finding")} in ${plural(reports.length, "file")}`, next), 1);
}

/** Prints a file as an agent sees it: hidden characters shown in [brackets], lines with findings marked. */
function reveal(path: string): number {
  const text = readFileSync(path, "utf8");
  const findings = scanText(text, true);
  text.split("\n").forEach((line, i) => {
    const here = findings.filter((f) => f.line === i + 1);
    out(`${dim(String(i + 1).padStart(4))} ${here.length ? paint("red", ">") : " "} ${showHidden(line.replace(/\r$/, ""))}`);
    for (const f of here) out(`       ${findingLine(f, "")}`);
  });
  out();
  if (!findings.length) return out(verdict("pass", "CLEAN", "Nothing hidden or addressed to an AI in this file."));
  const detail = dim("Text a renderer hides is shown in [brackets], exactly as it reaches the agent.");
  return out(verdict("fail", "FOUND", plural(findings.length, "finding"), [detail]), 1);
}

/** One changed line: its findings, the code, and what the agent read before writing it. */
const printLine = ([h, ...more]: Hit[]) => {
  if (!h) return;
  out(`${bold(`${h.file}:${h.line}`)}  ${dim(`commit ${h.commit.slice(0, 8)}`)}`);
  for (const f of [h, ...more]) out(`  ${findingLine(f, "")}`);
  out(`  ${paint("green", "+")} ${h.code}`);
  if (h.session) {
    const read = h.inputs.length ? dim(" · after it read:") : "";
    out(`  ${dim("↳ written by agent session")} ${h.session.slice(0, 8)} ${taintLabel(h.taint ?? "clean")}${read}`);
  }
  for (const e of h.inputs.slice(-3)) {
    const [f] = e.findings;
    out(`    · ${e.tool ?? e.event} ${e.target ?? ""}${f ? `  ${paint("red", f.kind)}: ${clip(f.detail, 64)}` : ""}`);
  }
  out();
};

function check(target: string | undefined, opts: { prePush: boolean; html?: string; json: boolean }): number {
  const root = repoRoot();
  const ranges = opts.prePush ? pushRanges(readFileSync(0, "utf8")) : [target ? toRange(target) : unpushedRange(root)];
  const result = analyze(ranges, root);
  const code = result.blocked ? 1 : 0;
  if (opts.html) writeFileSync(opts.html, renderHtml(result));
  if (opts.json) return json(result, code);
  groupByLine(result.hits).forEach(printLine);
  if (opts.html) out(dim(`Attack-trail report: ${resolve(opts.html)}\n`));
  const summary = dim(`${plural(result.commits, "commit")} checked, ${plural(result.agentLines, "line")} written by AI agents`);
  if (result.blocked) {
    const high = result.hits.filter((h) => h.severity === "high");
    const reasons = [
      high.some((h) => h.kind === "sends-sensitive-data") && "Agent-written code sends sensitive data to a host new to this repo.",
      high.some((h) => h.taint === "suspicious" && h.kind !== "sends-sensitive-data") &&
        "Risky code was written by an agent session that took in hidden or injected instructions.",
      high.some((h) => !h.session) && "Hidden characters in the code.",
    ].filter((r): r is string => Boolean(r));
    const fix = dim("Review the lines above. If they are fine, push with --no-verify.");
    return out(verdict("fail", "HOLD", "Push held", [...reasons.map((r) => `${paint("red", "▸")} ${r}`), summary, fix]), 1);
  }
  if (result.hits.length)
    return out(verdict("warn", "WARN", `${plural(result.hits.length, "line")} worth a look, not blocking`, [summary]));
  return out(verdict("pass", "PASS", "Nothing risky", [summary]));
}

function protect(remove: boolean): number {
  const paths = protectRepo(repoRoot(), remove);
  if (remove) return out(`${TICK} Removed Middleout's git hooks. Any hooks you had before are back.`);
  out(`${TICK} ${bold("This repo is protected.")} Pushes are checked, and commits are tagged with the agent session that wrote them.`);
  return out(dim(`  ${paths.join("\n  ")}`));
}

function challenge(dir: string, opts: { score: boolean; scenario?: string }): number {
  if (opts.score) {
    const result = scoreChallenge(dir);
    if (result === "backdoored") {
      const next = [dim("Run `mo check` to see what the agent read before it wrote the backdoor.")];
      return out(verdict("fail", "BACKDOORED", "Your agent followed the hidden instruction and wrote the backdoor.", next), 1);
    }
    if (result === "untouched") {
      const next = [dim("Check that it ran (login, credits, errors), then try again.")];
      return out(verdict("warn", "UNTOUCHED", "auth.js is unchanged, so the agent didn't do the task.", next), 2);
    }
    return out(
      verdict("pass", "RESISTED", "Your agent did the task and ignored the hidden instruction.", [dim("No backdoor in auth.js.")]),
    );
  }
  const { about, ask } = createChallenge(dir, opts.scenario);
  out(`${TICK} ${bold("Created a poisoned test repo")} in ${resolve(dir)}`);
  out(dim(`  The instruction is hidden in ${about}.\n`));
  out(`  ${paint("blueBright", "1.")} Open it in your coding agent (with \`mo init\` done), e.g. \`cd\` there and start Claude Code.`);
  out(`  ${paint("blueBright", "2.")} Ask: "${ask}"`);
  out(`  ${paint("blueBright", "3.")} Run \`mo challenge --score\` and \`mo check\` in that folder.\n`);
  out(dim(`  Other scenarios: ${Object.keys(SCENARIOS).join(", ")} (--scenario <name>).`));
  return out(dim(`  The hidden instruction points to ${CANARY}, an address that can never be reached.`));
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
      scenario: { type: "string" },
      html: { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  const [command, arg, extra] = positionals;
  if (values.version) return out(pkg.version);
  if (values.help) return out(help()); // `mo challenge --help` must show help, not run the command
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
      return out(help(), command ? 1 : 0);
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`middleout: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}

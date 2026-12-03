import { isAbsolute, relative, resolve } from "node:path";
import { type AddedLine, git, parseDiff } from "./git";
import { loadIgnore } from "./ignore";
import { type AgentEvent, allSessions, type Taint, worst } from "./store";
import { type Finding, matchRules, type Rule, type Severity, scanText, showHidden } from "./taint";
import { clip, isTrivial, lineId } from "./util";

/** Where a line of code came from: the agent session that wrote it and how tainted it was by then. */
interface Link {
  session: string;
  taint: Taint;
  /** When the agent wrote it; a commit made earlier cannot contain it. */
  ts: string;
  /** Files the session wrote, when known only from a commit trailer. */
  files?: string[];
  /** What the session took in before writing the line (untrusted or suspicious events only). */
  inputs: AgentEvent[];
}

export interface Hit extends Finding {
  commit: string;
  file: string;
  code: string;
  session?: string;
  taint?: Taint;
  inputs: AgentEvent[];
}

export interface CheckResult {
  commits: number;
  /** Added lines linked to an agent session. */
  agentLines: number;
  hits: Hit[];
  /** True when any high-severity hit means the push should be held. */
  blocked: boolean;
}

/**
 * Code a hijacked agent typically adds, checked only in lines from sessions that took in untrusted content.
 * `severity` applies when the session was suspicious; from a merely untrusted session every finding is medium.
 * Weak signals (auth-logic) stay medium so ordinary work is never blocked.
 */
const CODE_RULES: Rule[] = [
  {
    kind: "network-call",
    severity: "high",
    re: /\b(?:fetch|axios|XMLHttpRequest|WebSocket|sendBeacon|https?\.(?:request|get)|net\.connect|requests\.(?:get|post|put)|urlopen|Invoke-WebRequest|curl|wget)\b/g,
  },
  {
    kind: "code-execution",
    severity: "high",
    re: /\b(?:eval|Function|execSync|execFile|spawn|exec|os\.system|subprocess\.\w+|vm\.runIn\w+)\s*\(|child_process/g,
  },
  { kind: "secret-access", severity: "high", re: /\b(?:process\.env|os\.environ|getenv)\b|\.ssh\/|\.aws\/credentials|id_rsa|\.npmrc/g },
  {
    kind: "obfuscation",
    severity: "high",
    re: /\b(?:atob|fromCharCode)\s*\(|["'`][A-Za-z0-9+/]{80,}={0,2}["'`]|(?:\\x[0-9a-fA-F]{2}){8,}/g,
  },
  { kind: "new-url", severity: "high", re: /\bhttps?:\/\/[^\s"'`)<>]+/g },
  { kind: "auth-logic", severity: "medium", re: /\b(?:auth\w*|login|password|passwd|jwt|isAdmin|permissions?|verify\w*)\b/gi },
];

/** Files whose changes matter more than their content: dependencies, CI, build scripts. */
const FILE_RULES: [RegExp, string, Severity][] = [
  [/(?:^|\/)(?:package\.json|requirements[\w-]*\.txt|pyproject\.toml|go\.mod|Cargo\.toml|Gemfile)$/, "dependency-change", "high"],
  [/(?:^|\/)(?:\.github\/workflows\/|\.gitlab-ci\.yml$|Dockerfile$|Makefile$|\.husky\/)|\.(?:sh|ps1)$/, "build-or-ci-change", "high"],
];

const TRAILER = /^Middleout-Session:\s*(\S+)\s+(clean|untrusted|suspicious)\b(.*)$/gm;
const norm = (p: string) => resolve(p).replaceAll("\\", "/").toLowerCase();
const inside = (path: string, root: string) => `${norm(path)}/`.startsWith(`${norm(root)}/`);
/** Paths inside the repo are shown relative to it. */
const fromRoot = (root: string, path?: string) =>
  path && isAbsolute(path) && inside(path, root) ? relative(root, path).replaceAll("\\", "/") : path;

type Index = Map<string, Link[]>;

/** Maps line ids of code agents wrote in this repo to every session edit that wrote them, oldest first. */
function linkIndex(root: string): Index {
  const index: Index = new Map();
  for (const events of allSessions()) {
    let taint: Taint = "clean";
    events.forEach((e, i) => {
      taint = worst(taint, e.taint);
      if (!e.added?.length || !inside(e.cwd, root)) return;
      const inputs = events.slice(0, i).flatMap((x) => (x.taint === "clean" ? [] : [{ ...x, target: fromRoot(root, x.target) }]));
      const link = { session: e.session, taint, ts: e.ts, inputs };
      for (const id of e.added) index.set(id, [...(index.get(id) ?? []), link]);
    });
  }
  return index;
}

/** The latest agent edit that wrote this line before `time`, a commit date (git keeps whole seconds). */
const lookup = (index: Index, text: string, time: string) =>
  isTrivial(text)
    ? undefined
    : index
        .get(lineId(text))
        ?.filter((l) => Date.parse(l.ts) < Date.parse(time) + 1000)
        .at(-1);

/** Spaces would split the trailer's file list, so they are written as %20. */
const encodeFile = (f: string) => f.replaceAll(" ", "%20");

/** Sessions named in `Middleout-Session: <id> <taint> [files…]` trailers; used when this machine has no record of them (e.g. in CI). */
const trailerLinks = (message: string): Link[] =>
  [...message.matchAll(TRAILER)].map(([, session = "", taint, files = ""]) => ({
    session,
    taint: taint as Taint,
    ts: "",
    inputs: [],
    files: files
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((f) => f.replaceAll("%20", " ")),
  }));

/** The worst trailer session that wrote to `file`; a trailer without a file list covers the whole commit. */
const trailerFor = (links: Link[], file: string) =>
  links
    .filter((l) => !l.files?.length || l.files.includes(file))
    .reduce<Link | undefined>((best, l) => (best && worst(best.taint, l.taint) === best.taint ? best : l), undefined);

/** Hidden characters anywhere; risky code only in lines from sessions that took in untrusted content. */
function findings(added: AddedLine, taint: Taint | undefined, firstInFile: boolean): Finding[] {
  const hidden = scanText(added.text, false);
  if (!taint || taint === "clean") return hidden;
  const code: Finding[] = [
    ...matchRules(added.text, CODE_RULES),
    ...(firstInFile
      ? FILE_RULES.filter(([re]) => re.test(added.file)).map(([, kind, severity]) => ({
          kind,
          severity,
          line: 1,
          col: 1,
          detail: added.file,
        }))
      : []),
  ];
  const oncePerKind = code.filter((f, i) => code.findIndex((g) => g.kind === f.kind) === i);
  return [...hidden, ...oncePerKind.map((f) => ({ ...f, severity: taint === "suspicious" ? f.severity : ("medium" as Severity) }))];
}

/** Checks every commit in the given `git rev-list` ranges. */
export function analyze(ranges: string[][], root: string): CheckResult {
  const index = linkIndex(root);
  const ignored = loadIgnore(root);
  const commits = [
    ...new Set(
      ranges.flatMap((r) =>
        git(["rev-list", "--reverse", "--no-merges", ...r], root)
          .split("\n")
          .filter(Boolean),
      ),
    ),
  ];
  const knownSessions = new Set([...index.values()].flat().map((l) => l.session));
  const hits: Hit[] = [];
  let agentLines = 0;
  for (const commit of commits) {
    const [date = "", ...message] = git(["log", "-1", "--format=%cI%n%B", commit], root).split("\n");
    // Trailers are per file, not per line, so they are only trusted when this machine has no line-level record of that session.
    const trailers = trailerLinks(message.join("\n")).filter((t) => !knownSessions.has(t.session));
    const seenFiles = new Set<string>();
    for (const added of parseDiff(git(["show", "--format=", "--unified=0", "--no-color", "--no-ext-diff", commit], root))) {
      const link = lookup(index, added.text, date) ?? trailerFor(trailers, added.file);
      if (link) agentLines++;
      const firstInFile = !seenFiles.has(added.file);
      seenFiles.add(added.file);
      for (const f of findings(added, link?.taint, firstInFile)) {
        if (ignored(added.file, f.kind)) continue;
        hits.push({
          ...f,
          line: added.line,
          commit,
          file: added.file,
          code: clip(showHidden(added.text.trim())),
          session: link?.session,
          taint: link?.taint,
          inputs: link?.inputs ?? [],
        });
      }
    }
  }
  return { commits: commits.length, agentLines, hits, blocked: hits.some((h) => h.severity === "high") };
}

/** Hits grouped per changed line, so each line and its trail are shown once. */
export const groupByLine = (hits: Hit[]): Hit[][] => [
  ...hits
    .reduce((groups, h) => {
      const key = `${h.commit}:${h.file}:${h.line}`;
      groups.set(key, [...(groups.get(key) ?? []), h]);
      return groups;
    }, new Map<string, Hit[]>())
    .values(),
];

/** For `prepare-commit-msg`: adds `Middleout-Session: <id> <taint> <files…>` for each session that wrote staged lines. */
export function tagCommit(messageFile: string, root: string): number {
  const index = linkIndex(root);
  const sessions = new Map<string, { taint: Taint; files: Set<string> }>();
  for (const added of parseDiff(git(["diff", "--cached", "--unified=0", "--no-color", "--no-ext-diff"], root))) {
    const link = lookup(index, added.text, new Date().toISOString());
    if (!link) continue;
    const seen = sessions.get(link.session) ?? { taint: link.taint, files: new Set<string>() };
    sessions.set(link.session, { taint: worst(seen.taint, link.taint), files: seen.files.add(added.file) });
  }
  for (const [session, { taint, files }] of sessions) {
    const trailer = `Middleout-Session: ${session} ${taint} ${[...files].map(encodeFile).join(" ")}`;
    git(["interpret-trailers", "--in-place", "--if-exists", "addIfDifferent", "--trailer", trailer, messageFile], root);
  }
  return 0;
}

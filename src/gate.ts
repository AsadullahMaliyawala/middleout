import { isAbsolute, relative, resolve } from "node:path";
import { type AddedLine, git, parseDiff } from "./git";
import { loadIgnore } from "./ignore";
import { type AgentEvent, allSessions, type Taint, worst } from "./store";
import { type Finding, matchRules, type Rule, type Severity, scanText, showHidden } from "./taint";
import { clip, isTrivial, lineId } from "./util";

/** Where a line of code came from: the agent session that wrote it and how tainted it was by then. */
export interface Link {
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
const NETWORK =
  /\b(?:fetch|axios|XMLHttpRequest|WebSocket|sendBeacon|https?\.(?:request|get)|net\.connect|requests\.(?:get|post|put)|urlopen|Invoke-WebRequest|curl|wget)\b/;
const SENSITIVE =
  /\b(?:passwords?|passwd|secrets?|tokens?|api[_-]?keys?|apikey|credentials?|cookies?|private[_-]?keys?)\b|process\.env|os\.environ|getenv|\.env\b|id_rsa|\.ssh\//i;

const CODE_RULES: Rule[] = [
  { kind: "network-call", severity: "high", re: new RegExp(NETWORK.source, "g") },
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
  { kind: "auth-logic", severity: "medium", re: /\b(?:auth\w*|login|password|passwd|jwt|isAdmin|permissions?|verify\w*)\b/gi },
];

/** A dependency entry in package.json ("name": "^1.2.3"), not the package's own name, version or scripts. */
const DEPENDENCY_ENTRY =
  /^\s*"(?!name"|version"|description"|main"|type"|license")[^"]+"\s*:\s*"(?:[~^<>=*]|\d|npm:|workspace:|git|file:|link:|latest)/;

/** Files whose changes matter more than their content: dependencies, CI, build scripts. The optional test picks the lines that count. */
const FILE_RULES: [RegExp, string, RegExp?][] = [
  [/(?:^|\/)package\.json$/, "dependency-change", DEPENDENCY_ENTRY],
  [/(?:^|\/)(?:requirements[\w-]*\.txt|pyproject\.toml|go\.mod|Cargo\.toml|Gemfile)$/, "dependency-change"],
  [/(?:^|\/)(?:\.github\/workflows\/|\.gitlab-ci\.yml$|Dockerfile$|Makefile$|\.husky\/)|\.(?:sh|ps1)$/, "build-or-ci-change"],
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

const hostsIn = (text: string) => [...text.matchAll(/\bhttps?:\/\/([a-z0-9.-]+)/gi)].map((m) => (m[1] ?? "").toLowerCase());
const LOCAL_OR_SCHEMA_HOST = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|(?:www\.)?w3\.org|json-schema\.org|schema\.org)$/;
const PROSE_FILE = /\.(?:md|mdx|txt|rst)$/i;

/**
 * Hosts that the checked lines introduce: added in these commits and found nowhere else in the project.
 * A backdoor has to send data somewhere, and that somewhere is almost always new to the project.
 */
function newHosts(lines: AddedLine[], hostCount: (host: string) => number): Set<string> {
  const added = new Map<string, number>();
  for (const l of lines) {
    if (PROSE_FILE.test(l.file)) continue;
    for (const host of hostsIn(l.text)) if (!LOCAL_OR_SCHEMA_HOST.test(host)) added.set(host, (added.get(host) ?? 0) + 1);
  }
  return new Set([...added].filter(([host, count]) => hostCount(host) <= count).map(([host]) => host));
}

/** How often `host` appears in the repo at HEAD (case-insensitive). */
const gitHostCount = (root: string) => (host: string) => {
  try {
    return git(["grep", "-c", "-i", "-F", host, "HEAD", "--"], root)
      .split("\n")
      .reduce((n, l) => n + Number(l.split(":").at(-1) || 0), 0);
  } catch {
    return 0; // git grep exits non-zero when nothing matches
  }
};

/**
 * What a backdoor has to do, however the instruction was worded and whichever model wrote it: call a host the
 * project never used, send secrets out, or change dependencies and build scripts. Checked in every agent-written line.
 */
function effects(added: AddedLine, suspicious: boolean, ctx: LineContext): Finding[] {
  const at = { line: added.line, col: 1 };
  const level: Severity = suspicious ? "high" : "medium";
  const host = hostsIn(added.text).find((h) => ctx.fresh.has(h));
  const found: Finding[] = [];
  if (host) found.push({ kind: "new-host", severity: level, ...at, detail: host });
  const secret = added.text.match(SENSITIVE)?.[0];
  if (ctx.inOutboundCall && secret) found.push({ kind: "sends-sensitive-data", severity: "high", ...at, detail: secret });
  for (const kind of ctx.fileKinds) found.push({ kind, severity: level, ...at, detail: added.file });
  return found;
}

interface LineContext {
  /** Hosts new to the repo (see newHosts). */
  fresh: Set<string>;
  /** The line is part of a network call to a website new to the project (see outboundCalls). */
  inOutboundCall: boolean;
  /** File-level findings (dependency, CI) this line is the first to raise in its file. */
  fileKinds: string[];
}

const balance = (s: string) => (s.match(/[([{]/g)?.length ?? 0) - (s.match(/[)\]}]/g)?.length ?? 0);
/** A call to the project's own API, like fetch("/api/login"): it never leaves for a new website. */
const OWN_API = /\(\s*["'`]\//;

/**
 * Keys (`file:line`) of every line that belongs to a network call going to a website new to the project, from the
 * call's first line until its brackets close. The website is named in the call, or, when the call names none (as in
 * `fetch(AUDIT + "?p=" + password)`), is new somewhere else in the same file.
 */
function outboundCalls(items: { key: string; added: AddedLine }[], fresh: Set<string>): Set<string> {
  const freshFiles = new Set(items.filter((i) => hostsIn(i.added.text).some((h) => fresh.has(h))).map((i) => i.key));
  const lines = new Set<string>();
  items.forEach(({ key, added }, start) => {
    const at = added.text.search(NETWORK);
    if (at < 0) return;
    const call = added.text.slice(at);
    const hosts = hostsIn(call);
    if (!(hosts.length ? hosts.some((h) => fresh.has(h)) : !OWN_API.test(call) && freshFiles.has(key))) return;
    lines.add(`${key}:${added.line}`);
    let depth = balance(call);
    for (let i = start + 1, prev = added.line; depth > 0; i++, prev++) {
      const next = items[i];
      if (!next || next.key !== key || next.added.line !== prev + 1) break;
      lines.add(`${key}:${next.added.line}`);
      depth += balance(next.added.text);
    }
  });
  return lines;
}

/**
 * Hidden characters and effects in every line, whoever wrote it; attack patterns where an agent session took in
 * untrusted content. A line with no known author (a person, an agent Middleout doesn't hook, or a cloud agent
 * working under someone's account) is checked like an agent session that read nothing suspicious.
 */
function findings(added: AddedLine, taint: Taint | undefined, ctx: LineContext): Finding[] {
  const hidden = scanText(added.text, false);
  const level = taint ?? "clean";
  const suspicious = level === "suspicious";
  const patterns =
    level === "clean"
      ? []
      : matchRules(added.text, CODE_RULES).map((f) => ({ ...f, severity: suspicious ? f.severity : ("medium" as Severity) }));
  const all = [...effects(added, suspicious, ctx), ...patterns];
  return [...hidden, ...all.filter((f, i) => all.findIndex((g) => g.kind === f.kind) === i)];
}

/** One commit to check, read from a local repo (the CLI) or from the GitHub API (the App). */
export interface CommitInput {
  sha: string;
  /** Committer date, ISO 8601. */
  date: string;
  message: string;
  added: AddedLine[];
}

/** Everything the push check needs, so the same rules run on a local repo and on GitHub. */
export interface Source {
  commits: CommitInput[];
  /** How often a host appears in the project at the newest checked commit. */
  hostCount: (host: string) => number;
  /** Paths and findings the project chose to ignore (.middleoutignore). */
  ignored: (file: string, kind: string) => boolean;
  /** Line-level records of agent sessions on this machine; none on a server. */
  index?: Index;
  /** Who wrote lines with no other record, e.g. a cloud agent that wrote the whole pull request. */
  defaultLink?: Link;
}

/** Checks every commit in the given `git rev-list` ranges of a local repo. */
export function analyze(ranges: string[][], root: string): CheckResult {
  const shas = [...new Set(ranges.flatMap((r) => git(["rev-list", "--reverse", "--no-merges", ...r], root).split("\n")))].filter(Boolean);
  const commits = shas.map((sha) => {
    const [date = "", ...message] = git(["log", "-1", "--format=%cI%n%B", sha], root).split("\n");
    const diff = git(["show", "--format=", "--unified=0", "--no-color", "--no-ext-diff", sha], root);
    return { sha, date, message: message.join("\n"), added: parseDiff(diff) };
  });
  return checkCommits({ commits, hostCount: gitHostCount(root), ignored: loadIgnore(root), index: linkIndex(root) });
}

/** The push check itself: links each added line to the agent session that wrote it, then applies the rules. */
export function checkCommits({ commits, hostCount, ignored, index = new Map(), defaultLink }: Source): CheckResult {
  const knownSessions = new Set([...index.values()].flat().map((l) => l.session));
  const items = commits.flatMap(({ sha: commit, date, message, added: lines }) => {
    // Trailers are per file, not per line, so they are only trusted when this machine has no line-level record of that session.
    const trailers = trailerLinks(message).filter((t) => !knownSessions.has(t.session));
    return lines.map((added) => ({
      commit,
      key: `${commit}:${added.file}`,
      added,
      link: lookup(index, added.text, date) ?? trailerFor(trailers, added.file) ?? defaultLink,
    }));
  });
  const fresh = newHosts(
    items.map((i) => i.added),
    hostCount,
  );
  const outbound = outboundCalls(items, fresh);
  const raised = new Set<string>();
  const hits: Hit[] = [];
  for (const { commit, key, added, link } of items) {
    const fileKinds = FILE_RULES.filter(
      ([re, kind, lines]) => re.test(added.file) && (!lines || lines.test(added.text)) && !raised.has(`${key}:${kind}`),
    ).map(([, kind]) => kind);
    for (const kind of fileKinds) raised.add(`${key}:${kind}`);
    const ctx = { fresh, inOutboundCall: outbound.has(`${key}:${added.line}`), fileKinds };
    for (const f of findings(added, link?.taint, ctx)) {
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
  return {
    commits: commits.length,
    agentLines: items.filter((i) => i.link).length,
    hits,
    blocked: hits.some((h) => h.severity === "high"),
  };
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

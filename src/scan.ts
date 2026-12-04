import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { loadIgnore } from "./ignore";
import { type Finding, scanText } from "./taint";

export interface FileReport {
  file: string;
  /** Files agents read as instructions get the injection checks too. */
  agentFacing: boolean;
  /** The third-party package the file belongs to, when scanning with `deps`. */
  dependency?: string;
  findings: Finding[];
}

const SKIP_DIRS = new Set([".git", "dist", "build", ".next", "target", "__pycache__"]);
/** Tool caches (`.cache`, `.vitest-cache`, `.vite`) hold copies of the project's own files, not dependencies. */
const CACHE_DIR = /^\.(?:[\w-]*cache[\w-]*|vite)$/i;
/** Folders holding other people's code: skipped by default, scanned with `deps`. */
const DEPENDENCY_DIRS = new Set(["node_modules", "vendor", ".venv", "venv", "site-packages"]);

/** `node_modules/@scope/pkg/lib/x.js` → `@scope/pkg`; undefined outside dependency folders. */
function dependencyOf(rel: string): string | undefined {
  const parts = rel.split("/");
  const at = parts.reduce((last, p, i) => (DEPENDENCY_DIRS.has(p) ? i : last), -1);
  if (at < 0) return undefined;
  const [first = "", second = ""] = parts.slice(at + 1);
  return first.startsWith("@") ? `${first}/${second}` : first;
}
/** Instruction files agents load into their context on their own, relative to the project folder. */
export const INSTRUCTION_FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  "CLAUDE.local.md",
  "GEMINI.md",
  ".cursorrules",
  ".windsurfrules",
  ".clinerules",
  ".github/copilot-instructions.md",
];
const AGENT_FILES = new Set([...INSTRUCTION_FILES.map((f) => basename(f)), ".mcp.json", "mcp.json"]);
const MAX_BYTES = 2_000_000;

const isAgentFacing = (rel: string) =>
  AGENT_FILES.has(basename(rel)) ||
  /^(?:readme|contributing)\b/i.test(basename(rel)) ||
  /(?:^|\/)(?:\.(?:cursor|claude|windsurf|clinerules|continue|roo|kiro|junie|codex|gemini)|\.github\/instructions)\//.test(rel);

/** Inside a dependency every file is scanned (its dist/ too); in the project, build output is skipped. */
function* files(dir: string, deps: boolean, inDependency = false): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const isDependencyDir = DEPENDENCY_DIRS.has(entry.name);
    const skip =
      entry.name === ".git" || CACHE_DIR.test(entry.name) || (!inDependency && (SKIP_DIRS.has(entry.name) || (isDependencyDir && !deps)));
    if (entry.isDirectory() && !skip) yield* files(path, deps, inDependency || isDependencyDir);
    else if (entry.isFile()) yield path;
  }
}

/**
 * Scans every text file under `root`; binaries, very large files and `.middleoutignore` entries are skipped.
 * With `deps`, installed packages are scanned too, and all their text counts as agent-facing: a library can
 * carry instructions for the coding agents that read it.
 */
export function scanRepo(root: string, { deps = false } = {}): FileReport[] {
  const ignored = loadIgnore(root);
  return [...files(root, deps)].flatMap((path) => {
    const file = relative(root, path).replaceAll("\\", "/");
    if (ignored(file) || statSync(path).size > MAX_BYTES) return [];
    const bytes = readFileSync(path);
    if (bytes.subarray(0, 8000).includes(0)) return [];
    const dependency = dependencyOf(file);
    const agentFacing = isAgentFacing(file) || dependency !== undefined;
    const findings = scanText(bytes.toString("utf8"), agentFacing).filter((f) => !ignored(file, f.kind));
    return findings.length ? [{ file, agentFacing, dependency, findings }] : [];
  });
}

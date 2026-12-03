import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { loadIgnore } from "./ignore";
import { type Finding, scanText } from "./taint";

export interface FileReport {
  file: string;
  /** Files agents read as instructions get the injection checks too. */
  agentFacing: boolean;
  findings: Finding[];
}

const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", ".next", "vendor", "target", "__pycache__", ".venv"]);
const AGENT_FILES = new Set([
  "CLAUDE.md",
  "AGENTS.md",
  "GEMINI.md",
  ".cursorrules",
  ".windsurfrules",
  ".clinerules",
  "copilot-instructions.md",
  ".mcp.json",
  "mcp.json",
]);
const MAX_BYTES = 2_000_000;

const isAgentFacing = (rel: string) =>
  AGENT_FILES.has(basename(rel)) ||
  /^(?:readme|contributing)\b/i.test(basename(rel)) ||
  /(?:^|\/)\.(?:cursor|claude|windsurf|clinerules)\//.test(rel);

function* files(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) yield* files(path);
    else if (entry.isFile()) yield path;
  }
}

/** Scans every text file under `root`; binaries, very large files and `.middleoutignore` entries are skipped. */
export function scanRepo(root: string): FileReport[] {
  const ignored = loadIgnore(root);
  return [...files(root)].flatMap((path) => {
    const file = relative(root, path).replaceAll("\\", "/");
    if (ignored(file) || statSync(path).size > MAX_BYTES) return [];
    const bytes = readFileSync(path);
    if (bytes.subarray(0, 8000).includes(0)) return [];
    const agentFacing = isAgentFacing(file);
    const findings = scanText(bytes.toString("utf8"), agentFacing).filter((f) => !ignored(file, f.kind));
    return findings.length ? [{ file, agentFacing, findings }] : [];
  });
}

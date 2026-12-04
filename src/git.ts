import { execFileSync } from "node:child_process";

/** Runs git and returns its output; throws with git's own message on failure. */
export function git(args: string[], cwd = process.cwd()): string {
  try {
    return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch (err) {
    const stderr = String((err as { stderr?: unknown }).stderr ?? "").trim();
    throw new Error(stderr.split("\n")[0] || (err as Error).message);
  }
}

export const repoRoot = (cwd = process.cwd()): string => git(["rev-parse", "--show-toplevel"], cwd).trim();

export interface AddedLine {
  file: string;
  line: number;
  text: string;
}

/** Added lines of a unified diff, with their new line numbers. Deleted files are skipped. */
export function parseDiff(diff: string): AddedLine[] {
  const added: AddedLine[] = [];
  let file = "";
  let line = 0;
  let header = false;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("diff --git")) header = true;
    else if (header && raw.startsWith("+++ ")) file = raw.slice(4).replace(/^b\//, "").trim();
    else if (raw.startsWith("@@")) {
      header = false;
      line = Number(/\+(\d+)/.exec(raw)?.[1] ?? 0);
    } else if (!header && raw.startsWith("+") && file !== "/dev/null")
      added.push({ file, line: line++, text: raw.slice(1).replace(/\r$/, "") });
    else if (!header && raw.startsWith(" ")) line++;
  }
  return added;
}

/** A commit range as `git rev-list` arguments: `a..b` as is, a single commit as just that commit. */
export const toRange = (target: string): string[] => (target.includes("..") ? [target] : ["-1", target]);

/** Commits not pushed yet: everything since the upstream branch, or everything not on any remote. */
export function unpushedRange(root: string): string[] {
  try {
    git(["rev-parse", "--verify", "--quiet", "@{upstream}"], root);
    return ["@{upstream}..HEAD"];
  } catch {
    return ["HEAD", "--not", "--remotes"];
  }
}

const ZERO = /^0+$/;

/** Ranges being pushed, from the lines git gives a pre-push hook: `<local ref> <sha> <remote ref> <sha>`. */
export const pushRanges = (stdin: string): string[][] =>
  stdin
    .split("\n")
    .map((l) => l.trim().split(/\s+/))
    .filter(([, local]) => local && !ZERO.test(local))
    .map(([, local = "", , remote = ""]) => (ZERO.test(remote) ? [local, "--not", "--remotes"] : [`${remote}..${local}`]));

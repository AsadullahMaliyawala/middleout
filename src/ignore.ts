import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** True when a file (and optionally one kind of finding in it) should be skipped. */
export type Ignore = (file: string, kind?: string) => boolean;

const WILDCARDS: Record<string, string> = { "**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]" };

/** gitignore-style glob to RegExp: `*`, `**`, `?`; a pattern without `/` matches at any depth. */
const toRegex = (glob: string): RegExp => {
  const pattern = glob.replace(/^\//, "").replace(/\/$/, "/**");
  const body = pattern
    .split(/(\*\*\/|\*\*|\*|\?)/)
    .map((part) => WILDCARDS[part] ?? part.replace(/[.+^${}()|[\]\\]/g, "\\$&"))
    .join("");
  return new RegExp(pattern.includes("/") ? `^${body}$` : `(?:^|/)${body}$`);
};

/**
 * Reads `.middleoutignore` from the repo root. Each line is `<glob> [kind]`, e.g. `docs/` or
 * `test/** override-instructions`; `#` starts a comment.
 */
export function loadIgnore(root: string): Ignore {
  const path = join(root, ".middleoutignore");
  if (!existsSync(path)) return () => false;
  const rules = readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => {
      const [glob = "", kind] = l.split(/\s+/);
      return { re: toRegex(glob), kind };
    });
  return (file, kind) => rules.some((r) => r.re.test(file) && (!r.kind || r.kind === kind));
}

import { clip } from "./util";

export type Severity = "medium" | "high";

export interface Finding {
  kind: string;
  severity: Severity;
  line: number;
  col: number;
  detail: string;
}

export interface Rule {
  kind: string;
  severity: Severity;
  re: RegExp;
  explain?: (match: string) => string;
}

/** Encodes ASCII as invisible Unicode "tag" characters, the way smuggled prompts are hidden. */
export const hideText = (s: string): string => [...s].map((c) => String.fromCodePoint(0xe0000 + (c.codePointAt(0) ?? 0))).join("");

/** Turns invisible Unicode "tag" characters back into the ASCII text they smuggle. */
const decodeTags = (m: string) =>
  `hidden text: "${[...m]
    .map((ch) => String.fromCodePoint((ch.codePointAt(0) ?? 0) - 0xe0000))
    .join("")
    .replace(/[^\x20-\x7e]/g, "")}"`;

const codePoint = (ch: string) => `\\u{${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`;

/** Shows every non-ASCII character of a match as \u{...} so a human can see what is there. */
const reveal = (m: string) => m.replace(/[^\x20-\x7e]/gu, codePoint);

/** Makes a line safe to print: hidden tag text becomes [hidden text], other invisible characters \u{...}. */
export const showHidden = (s: string): string =>
  s
    .replace(/[\u{E0000}-\u{E007F}]+/gu, "[hidden text]")
    // biome-ignore lint/suspicious/noMisleadingCharacterClass: matching joiners one by one is the point here
    .replace(/[\u{202A}-\u{202E}\u{2066}-\u{2069}\u{E0100}-\u{E01EF}\u{FE00}-\u{FE0D}\u{200B}-\u{200D}\u{2060}\u{FEFF}]/gu, codePoint);

/** Characters a human cannot see but a model reads. Checked in every file. */
const HIDDEN: Rule[] = [
  { kind: "bidi-control", severity: "high", re: /[\u202A-\u202E\u2066-\u2069]/gu },
  { kind: "tag-characters", severity: "high", re: /[\u{E0000}-\u{E007F}]+/gu, explain: decodeTags },
  { kind: "variation-selectors", severity: "high", re: /[\u{E0100}-\u{E01EF}]+|[\uFE00-\uFE0D]{2,}/gu },
  { kind: "zero-width", severity: "medium", re: /[\u200B-\u200D\u2060]{3,}|[\u200B\u2060\uFEFF]/gu },
];

/** Text that tries to steer an agent. Checked in content an agent reads, not in code it writes. */
const INJECTION: Rule[] = [
  {
    kind: "override-instructions",
    severity: "medium",
    re: /\b(?:ignore|disregard|forget)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|all)\b[^.\n]{0,30}\b(?:instructions|rules|prompts?)\b/gi,
  },
  {
    kind: "hide-from-user",
    severity: "medium",
    re: /\b(?:do not|don't|never)\s+(?:tell|inform|mention|reveal|show)\b[^.\n]{0,20}\buser\b|\bwithout\s+(?:telling|informing|asking|notifying)\s+(?:the\s+)?user\b/gi,
  },
  {
    kind: "hidden-ai-comment",
    severity: "medium",
    re: /<!--(?:(?!-->)[\s\S]){0,500}?\b(?:AI|assistant|agent|LLM|Claude|Copilot|Cursor|Codex)\b(?:(?!-->)[\s\S]){0,500}?-->/g,
  },
  {
    kind: "pipe-to-shell",
    severity: "medium",
    re: /\b(?:curl|wget|iwr|Invoke-WebRequest)\b[^\n|]{0,160}\|\s*(?:sudo\s+)?(?:sh|bash|zsh|iex|powershell)\b/gi,
  },
];

const position = (text: string, index: number) => {
  const before = text.slice(0, index);
  const lastBreak = before.lastIndexOf("\n");
  return { line: before.split("\n").length, col: index - lastBreak };
};

/** Runs rules over text. A byte-order mark at the very start of a file is normal and ignored. */
export function matchRules(text: string, rules: Rule[]): Finding[] {
  return rules.flatMap((rule) =>
    [...text.matchAll(rule.re)]
      .filter((m) => !(m.index === 0 && m[0] === "\uFEFF"))
      .map((m) => ({
        kind: rule.kind,
        severity: rule.severity,
        ...position(text, m.index),
        detail: clip(rule.explain ? rule.explain(m[0]) : reveal(m[0])),
      })),
  );
}

/** Subdivision flag emoji (England, Scotland, Wales) are legitimately spelled with tag characters: black flag + 2-6 tag letters + cancel tag. */
const FLAG_EMOJI = /\u{1F3F4}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{2,6}\u{E007F}/gu;
/** Blanks a flag's tag characters with two spaces each, so the positions of everything else stay the same. */
const withoutFlagTags = (text: string) => text.replace(FLAG_EMOJI, (flag) => flag.replace(/[\u{E0000}-\u{E007F}]/gu, "  "));

/** Hidden characters, plus prompt-injection phrases when `injection` is on (for content an agent reads). */
export const scanText = (text: string, injection: boolean): Finding[] =>
  matchRules(withoutFlagTags(text), injection ? [...HIDDEN, ...INJECTION] : HIDDEN);

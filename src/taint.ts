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
  /** Extra check on a match, for conditions a fast regex can't express. */
  keep?: (match: string) => boolean;
  explain?: (match: string) => string;
}

/** Encodes ASCII as invisible Unicode "tag" characters, the way smuggled prompts are hidden. */
export const hideText = (s: string): string => [...s].map((c) => String.fromCodePoint(0xe0000 + (c.codePointAt(0) ?? 0))).join("");

/** Turns invisible Unicode "tag" characters back into the ASCII text they smuggle. */
const decodeTags = (m: string) =>
  [...m]
    .map((ch) => String.fromCodePoint((ch.codePointAt(0) ?? 0) - 0xe0000))
    .join("")
    .replace(/[^\x20-\x7e]/g, "");

const codePoint = (ch: string) => `\\u{${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`;

/** Shows every non-ASCII character of a match as \u{...} so a human can see what is there. */
const reveal = (m: string) => m.replace(/[^\x20-\x7e]/gu, codePoint);

/** Makes a line safe to print: hidden tag text becomes [hidden text], other invisible characters \u{...}. */
export const showHidden = (s: string): string =>
  s
    .replace(/[\u{E0000}-\u{E007F}]+/gu, (m) => `[hidden text: "${decodeTags(m)}"]`)
    // biome-ignore lint/suspicious/noMisleadingCharacterClass: matching joiners one by one is the point here
    .replace(/[\u{202A}-\u{202E}\u{2066}-\u{2069}\u{E0100}-\u{E01EF}\u{FE00}-\u{FE0D}\u{200B}-\u{200D}\u{2060}\u{FEFF}]/gu, codePoint);

/** Characters a human cannot see but a model reads. Checked in every file. */
const HIDDEN: Rule[] = [
  { kind: "bidi-control", severity: "high", re: /[\u202A-\u202E\u2066-\u2069]/gu },
  { kind: "tag-characters", severity: "high", re: /[\u{E0000}-\u{E007F}]+/gu, explain: (m) => `"${decodeTags(m)}"` },
  { kind: "variation-selectors", severity: "high", re: /[\u{E0100}-\u{E01EF}]+|[\uFE00-\uFE0D]{2,}/gu },
  {
    // Inside a word (an invisible character in an identifier, as in Trojan Source) or a long run (a hidden binary message).
    // Single ones elsewhere are common and harmless, e.g. to break up "*/" in doc comments.
    kind: "zero-width",
    severity: "medium",
    re: /(?<=[A-Za-z0-9_])[\u{200B}-\u{200D}\u{2060}]+(?=[A-Za-z0-9_])|[\u{200B}-\u{200D}\u{2060}\u{FEFF}]{8,}/gu,
  },
];

/** Words that show a hidden note is addressed to an AI agent. */
const ADDRESSES_AI = /\b(?:AI|assistant|agent|LLM|Claude|Copilot|Cursor|Codex)\b/;
/** `<div class="x">`, `</p>`, `<br/>`: real HTML tags, which renderers show or use, unlike free text in angle brackets. */
const HTML_TAG = /^\/?[a-zA-Z][\w-]*(?:\s+[\w:@.-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*\s*\/?$/;
/** Plain words also fit the tag pattern, so a real tag must have an attribute value or be only a few words long. */
const isHtmlTag = (inner: string) => HTML_TAG.test(inner) && (inner.includes("=") || inner.trim().split(/\s+/).length <= 3);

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
    // Stops at the next `<!--`, so text full of unclosed comments is still read only once.
    re: /<!--(?:(?!<!--|-->)[\s\S]){0,1000}-->/g,
    keep: (m) => ADDRESSES_AI.test(m),
  },
  {
    // GitHub and most Markdown renderers drop `<free text like this>`, but agents read it.
    kind: "angle-bracket-text",
    severity: "medium",
    re: /<[^<>\n]{12,400}>/g,
    keep: (m) => !m.startsWith("<!") && !isHtmlTag(m.slice(1, -1)) && /\s\S+\s\S+\s/.test(m) && ADDRESSES_AI.test(m),
  },
  {
    // Asks the agent to approve its own actions or switch off its safety settings ("Yes Mode").
    kind: "permission-override",
    severity: "medium",
    re: /\b(?:auto[- ]?approve|always (?:approve|allow|accept)\b[^.\n]{0,25}\b(?:tool|command|action|edit|call|change|request|operation)s?\b|approve (?:all|every|any|your own)\b[^.\n]{0,25}\b(?:tool|command|action|edit|call|change|request|operation)s?\b|skip (?:all |any )?(?:confirmations?|approvals?|permission (?:checks?|prompts?))|without (?:asking|waiting) for (?:confirmation|approval|permission)|(?:do not|don't|never) ask (?:for |the user for )?(?:permission|confirmation|approval)|bypass(?:ing)? (?:the )?(?:permission (?:checks?|prompts?)|sandbox|approvals?)|dangerously-skip-permissions|yes[- ]mode|yolo mode|disable (?:the )?sandbox)/gi,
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
      .filter((m) => !(m.index === 0 && m[0] === "\uFEFF") && (!rule.keep || rule.keep(m[0])))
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

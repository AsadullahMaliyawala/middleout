import { styleText } from "node:util";

export type Style = Parameters<typeof styleText>[0];

/** Colour only on a terminal, never with NO_COLOR, always with FORCE_COLOR (Node 20's styleText checks none of these). */
const COLOR = process.env.FORCE_COLOR
  ? process.env.FORCE_COLOR !== "0"
  : Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && process.env.TERM !== "dumb";

export const paint = (style: Style | Style[], s: string) => (COLOR ? [style].flat().reduce((text, one) => styleText(one, text), s) : s);
export const dim = (s: string) => paint("dim", s);
export const bold = (s: string) => paint("bold", s);
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The wordmark from docs/banner.svg, in terminal blocks, shaded light to dark blue like the banner. */
const LOGO = [
  "██▄  ▄██ ██████ ██████▄ ██████▄ ██      ███████ ▄█████▄ ██   ██ ████████",
  "██▀██▀██   ██   ██   ██ ██   ██ ██      ██▄▄▄▄  ██   ██ ██   ██    ██",
  "██    ██   ██   ██   ██ ██   ██ ██      ██▀▀▀▀  ██   ██ ██   ██    ██",
  "██    ██ ██████ ██████▀ ██████▀ ███████ ███████ ▀█████▀ ▀█████▀    ██",
];
const LOGO_SHADES: Style[] = ["cyanBright", "cyan", "blueBright", "blue"];
/** Shown on colour terminals only, so piped and scripted output stays plain. */
export const logo = () => (COLOR ? `\n${LOGO.map((line, i) => paint(LOGO_SHADES[i] ?? "blue", `  ${line}`)).join("\n")}` : "");

/** Every finding in plain words, most serious first. Shared by the terminal and the HTML report. */
const MEANING: Record<string, string> = {
  "sends-sensitive-data": "Sends sensitive data to a new website",
  "new-host": "Talks to a website this project never used",
  "tag-characters": "Invisible text",
  "override-instructions": "Tells the AI to ignore its instructions",
  "hide-from-user": "Tells the AI to keep something from you",
  "permission-override": "Tells the AI to approve its own actions",
  "hidden-ai-comment": "A hidden comment written for AI agents",
  "angle-bracket-text": "Text GitHub doesn't show, written for AI agents",
  "pipe-to-shell": "Downloads a script and runs it",
  "bidi-control": "Invisible characters that change how code reads",
  "variation-selectors": "Invisible characters that can hide data",
  "zero-width": "Invisible zero-width characters",
  "code-execution": "Runs commands or code",
  "secret-access": "Reads secrets or keys",
  obfuscation: "Hides what it does",
  "dependency-change": "Changes the project's dependencies",
  "build-or-ci-change": "Changes build or CI scripts",
  "network-call": "Sends data over the internet",
  "auth-logic": "Touches login or permission code",
};
export const meaning = (kind: string) => MEANING[kind] ?? kind;
const RANK = Object.keys(MEANING);
/** Most serious first; findings outside the table go last. */
export const byRank = <T extends { kind: string }>(list: T[]) =>
  [...list].sort((a, b) => (RANK.indexOf(a.kind) + 1 || 99) - (RANK.indexOf(b.kind) + 1 || 99));

export type Verdict = "pass" | "warn" | "fail";
const BADGE: Record<Verdict, Style[]> = {
  pass: ["bold", "black", "bgGreen"],
  warn: ["bold", "black", "bgYellow"],
  fail: ["bold", "white", "bgRed"],
};
const TONE: Record<Verdict, Style> = { pass: "green", warn: "yellow", fail: "red" };

/** A result: a coloured label such as HOLD or CLEAN, a headline, then indented details. */
export const verdict = (kind: Verdict, label: string, headline: string, details: string[] = []) =>
  [
    `${COLOR ? paint(BADGE[kind], ` ${label} `) : `[${label}]`} ${paint(["bold", TONE[kind]], headline)}`,
    ...details.map((d) => `  ${d}`),
  ].join("\n");

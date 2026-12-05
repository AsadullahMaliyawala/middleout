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

import { createHash } from "node:crypto";

/** Shortens text for display and logs. */
export const clip = (s: string, max = 120): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Masks well-known secret formats so they never land in Middleout's logs. */
export const mask = (s: string): string => s.replace(/\b(?:sk-[\w-]{16,}|gh[pousr]_\w{20,}|AKIA[0-9A-Z]{16}|xox[abp]-[\w-]{10,})/g, "***");

/** Every string inside any JSON-like value, depth first. */
export const strings = (v: unknown): string[] =>
  typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : [];

/** Lines too common to say who wrote them, e.g. `}` or `return;`. Never used for linking. */
export const isTrivial = (line: string): boolean => (line.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 6;

/** Escapes text for HTML output. */
export const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

/** Stable short id for one line of code, ignoring indentation. */
export const lineId = (line: string): string => createHash("sha1").update(line.trim()).digest("hex").slice(0, 12);

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Finding } from "./taint";

/** How much a session should be trusted, from best to worst. */
const TAINTS = ["clean", "untrusted", "suspicious"] as const;
export type Taint = (typeof TAINTS)[number];
export const worst = (a: Taint, b: Taint): Taint => (TAINTS.indexOf(a) >= TAINTS.indexOf(b) ? a : b);

/** One thing an agent did, as recorded by a hook. */
export interface AgentEvent {
  ts: string;
  session: string;
  agent: string;
  cwd: string;
  event: string;
  tool?: string;
  target?: string;
  taint: Taint;
  findings: Finding[];
  /** Line ids of code the agent wrote (see lineId); used to link commits back to sessions. */
  added?: string[];
}

export interface SessionSummary {
  id: string;
  agent: string;
  cwd: string;
  started: string;
  ended: string;
  events: number;
  taint: Taint;
  findings: number;
}

export const home = (): string => process.env.MIDDLEOUT_HOME ?? join(homedir(), ".middleout");
const sessionsDir = () => join(home(), "sessions");
const sessionFile = (id: string) => join(sessionsDir(), `${id.replace(/[^\w.-]/g, "_").slice(0, 100)}.jsonl`);

export const hasSession = (id: string): boolean => existsSync(sessionFile(id));

export function record(e: AgentEvent): void {
  mkdirSync(sessionsDir(), { recursive: true });
  appendFileSync(sessionFile(e.session), `${JSON.stringify(e)}\n`);
}

/** Events of one session; unreadable lines (e.g. a crash mid-write) are skipped. */
export function readSession(id: string): AgentEvent[] {
  const file = sessionFile(id);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        return line ? [JSON.parse(line) as AgentEvent] : [];
      } catch {
        return [];
      }
    });
}

/** Every recorded session, as its list of events. */
export const allSessions = (): AgentEvent[][] =>
  existsSync(sessionsDir())
    ? readdirSync(sessionsDir())
        .filter((f) => f.endsWith(".jsonl"))
        .map((f) => readSession(f.slice(0, -".jsonl".length)))
    : [];

/** All recorded sessions, newest first. */
export function listSessions(): SessionSummary[] {
  return allSessions()
    .flatMap((events) => {
      const [first] = events;
      const last = events.at(-1);
      if (!first || !last) return [];
      return [
        {
          id: first.session,
          agent: first.agent,
          cwd: first.cwd,
          started: first.ts,
          ended: last.ts,
          events: events.length,
          taint: events.reduce<Taint>((t, e) => worst(t, e.taint), "clean"),
          findings: events.reduce((n, e) => n + e.findings.length, 0),
        },
      ];
    })
    .sort((a, b) => b.ended.localeCompare(a.ended));
}

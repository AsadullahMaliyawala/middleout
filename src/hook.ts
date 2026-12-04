import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { INSTRUCTION_FILES } from "./scan";
import { type AgentEvent, hasSession, home, record, type Taint } from "./store";
import { scanText } from "./taint";
import { clip, isTrivial, lineId, mask, strings } from "./util";

type Json = Record<string, unknown>;

/*
 * Every agent sends a differently shaped JSON object to its hooks: Claude Code, Codex, Gemini CLI and
 * Devin use snake_case `tool_input`/`tool_response`, Copilot uses camelCase `toolArgs`/`toolResult`,
 * Cursor and Windsurf name the action in the event itself (`afterFileEdit`, `post_write_code`) and
 * nest details in `tool_info`. `normalize` maps all of them onto one shape.
 */
interface Call {
  session: string;
  cwd: string;
  event: string;
  tool?: string;
  input: Json;
  response: unknown;
  prompt?: string;
}

/** Events that already say which kind of tool ran. */
const EVENT_TOOLS: Record<string, string> = {
  afterFileEdit: "Edit",
  post_write_code: "Edit",
  beforeReadFile: "Read",
  pre_read_code: "Read",
  beforeShellExecution: "Bash",
  afterShellExecution: "Bash",
  post_run_command: "Bash",
  beforeMCPExecution: "mcp",
  afterMCPExecution: "mcp",
  post_mcp_tool_use: "mcp",
};
const IS_EDIT =
  /^(?:edit|write|multi_?edit|notebook_?edit|replace|write_file|apply_patch|patch|create|create_file|edit_file|str_replace\w*|insert)$/i;
const IS_READ = /^(?:read|read_file|read_many_files|view|notebook_read)$/i;
const IS_EXTERNAL = /^mcp|^web|web_?fetch|web_?search|browse/i;
/** Keys that hold the new text an edit writes. Old text (`old_string`, `oldString`) is never collected. */
const WRITTEN_KEYS = new Set(["content", "new_string", "newString", "new_str", "file_text", "new_source", "newText"]);
const looksLikePatch = (s: string) => s.includes("*** Begin Patch") || /^(?:diff --git|@@ )/m.test(s);

const first = (...values: unknown[]) => values.find((v) => v !== undefined && v !== null && v !== "");
const text = (v: unknown) => (typeof v === "string" ? v : undefined);
const asJson = (v: unknown): Json => {
  if (typeof v === "string") {
    try {
      return asJson(JSON.parse(v));
    } catch {
      return {};
    }
  }
  return v && typeof v === "object" ? (v as Json) : {};
};

function normalize(agent: string, raw: Json): Call {
  const info = asJson(raw.tool_info);
  const event = String(first(raw.hook_event_name, raw.agent_action_name, raw.hookName, "unknown"));
  const named = text(first(raw.tool_name, raw.toolName, raw.tool, info.mcp_tool_name));
  const kind = EVENT_TOOLS[event];
  const roots = first(raw.workspace_roots, raw.workspaceRoots);
  return {
    session: String(
      first(raw.session_id, raw.sessionId, raw.sessionID, raw.conversation_id, raw.trajectory_id, raw.taskId, `${agent}-unknown`),
    ),
    cwd: String(first(raw.cwd, Array.isArray(roots) ? roots[0] : undefined, info.cwd, process.env.CLAUDE_PROJECT_DIR, process.cwd())),
    event,
    tool: kind === "mcp" ? `mcp__${named ?? "tool"}` : (kind ?? named),
    // Event-named hooks (Cursor, Windsurf) put the details at the top level or in tool_info.
    input: kind ? { ...raw, ...info } : asJson(first(raw.tool_input, raw.toolArgs, raw.args)),
    response: first(raw.tool_response, raw.toolResult, raw.tool_result, raw.result_json, raw.output, info.mcp_result, raw.content),
    prompt: text(first(raw.prompt, info.user_prompt)),
  };
}

/** New text an edit puts into files: written-content keys plus the `+` lines of any patch. */
function writtenLines(v: unknown): string[] {
  if (typeof v === "string") return looksLikePatch(v) ? v.split(/\r?\n/).flatMap((l) => (/^\+(?!\+\+)/.test(l) ? [l.slice(1)] : [])) : [];
  if (!v || typeof v !== "object") return [];
  return Object.entries(v).flatMap(([k, val]) => (typeof val === "string" && WRITTEN_KEYS.has(k) ? val.split(/\r?\n/) : writtenLines(val)));
}

/** Text the agent took in. Hooks that fire before a read (Cursor, Windsurf) may only give the path, so the file is read here. */
function readText(call: Call, target: string | undefined): string {
  const given = strings(call.response).join("\n");
  if (given || !call.tool || !IS_READ.test(call.tool) || !target) return given;
  const path = resolve(call.cwd, target);
  return existsSync(path) && statSync(path).isFile() && statSync(path).size < 2_000_000 ? readFileSync(path, "utf8") : "";
}

/**
 * Turns one hook call into an event.
 * Content the agent reads is checked for hidden text and injection phrases; code it writes and
 * the user's own prompt are checked for hidden characters only.
 */
export function toEvent(agent: string, raw: Json): AgentEvent {
  const call = normalize(agent, raw);
  const { input, tool } = call;
  const isEdit = tool !== undefined && IS_EDIT.test(tool);
  const patchedFile = text(input.command)?.match(/\*\*\* (?:Update|Add) File: (.+)/)?.[1]; // Codex apply_patch
  const [target] = strings(
    first(
      patchedFile,
      input.file_path,
      input.filePath,
      input.path,
      input.absolute_path,
      input.notebook_path,
      input.url,
      input.command,
      input.command_line,
      input.query,
      input.pattern,
    ),
  );
  const written = isEdit ? writtenLines([input, call.response]) : [];
  const content = call.prompt ?? (isEdit ? written.join("\n") : readText(call, target));
  // Tools often return the same content twice (e.g. output and a preview); report each finding once.
  const findings = scanText(content, !isEdit && call.prompt === undefined).filter(
    (f, i, all) => all.findIndex((g) => g.kind === f.kind && g.detail === f.detail) === i,
  );
  const taint: Taint = findings.length ? "suspicious" : tool && IS_EXTERNAL.test(tool) ? "untrusted" : "clean";
  return {
    ts: new Date().toISOString(),
    session: call.session,
    agent,
    cwd: call.cwd,
    event: call.event,
    tool,
    target: target === undefined ? undefined : clip(mask(target), 200),
    taint,
    findings,
    added: isEdit ? [...new Set(written.filter((l) => !isTrivial(l)).map(lineId))] : undefined,
  };
}

/** What each agent expects on stdout. Gemini CLI parses stdout as JSON; Cursor's "before" hooks need an explicit allow. */
const REPLY: Record<string, string> = { gemini: "{}", cursor: '{"permission":"allow","continue":true}' };

/** Entry point for `mo hook <agent>`. Never blocks or breaks the agent: errors go to a log file. */
/**
 * Instruction files (AGENTS.md, CLAUDE.md, …) go into the agent's context without any tool call a hook
 * could see, so they are checked once, when a session's first event arrives. Only files with findings are recorded.
 */
function autoLoaded(agent: string, session: string, cwd: string): AgentEvent[] {
  return INSTRUCTION_FILES.flatMap((name) => {
    const path = join(cwd, name);
    if (!existsSync(path) || !statSync(path).isFile() || statSync(path).size > 2_000_000) return [];
    const findings = scanText(readFileSync(path, "utf8"), true);
    if (!findings.length) return [];
    return [
      {
        ts: new Date().toISOString(),
        session,
        agent,
        cwd,
        event: "SessionStart",
        tool: "instructions",
        target: name,
        taint: "suspicious",
        findings,
      },
    ];
  });
}

export function runHook(agent: string, stdin = () => readFileSync(0, "utf8")): number {
  try {
    const event = toEvent(agent, asJson(JSON.parse(stdin())));
    if (!hasSession(event.session)) autoLoaded(agent, event.session, event.cwd).forEach(record);
    record(event);
  } catch (err) {
    mkdirSync(home(), { recursive: true });
    appendFileSync(join(home(), "errors.log"), `${new Date().toISOString()} hook ${agent}: ${String(err)}\n`);
  }
  if (REPLY[agent]) process.stdout.write(REPLY[agent]);
  return 0;
}

import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { git } from "./git";
import { strings } from "./util";

type Json = Record<string, unknown>;

interface Agent {
  label: string;
  /** The agent's config folder; it existing means the agent is installed. */
  home: () => string;
  /** Hook config, relative to `home()` (user level) and to the repo (project level). */
  userFile: string;
  projectFile: string;
  /**
   * nested: `{hooks: {Event: [{matcher, hooks: [{type, command}]}]}}` (Claude Code, Codex, Gemini CLI)
   * flat:   `{version, hooks: {event: [{command}]}}` (Copilot, Cursor, Windsurf)
   * plugin: a JS plugin file Middleout owns (OpenCode)
   */
  shape: "nested" | "flat" | "plugin";
  /** Events to hook, with a matcher for tool events where the agent wants one. */
  events: Record<string, string | undefined>;
  /** Extra fields: top-level (e.g. `version`) and per hook entry (e.g. Gemini's `name`). */
  top?: Json;
  entry?: Json;
  /** The whole file belongs to Middleout, so uninstalling deletes it. */
  ownFile?: boolean;
  note?: string;
}

const HOME = homedir();
const none = undefined;

export const AGENTS = {
  claude: {
    label: "Claude Code",
    home: () => process.env.CLAUDE_CONFIG_DIR ?? join(HOME, ".claude"),
    userFile: "settings.json",
    projectFile: ".claude/settings.json",
    shape: "nested",
    events: { PostToolUse: "*", UserPromptSubmit: none },
    note: "Devin CLI reads these Claude Code hooks too.",
  },
  codex: {
    label: "OpenAI Codex",
    home: () => process.env.CODEX_HOME ?? join(HOME, ".codex"),
    userFile: "hooks.json",
    projectFile: ".codex/hooks.json",
    shape: "nested",
    events: { PostToolUse: none, UserPromptSubmit: none },
    note: "Codex skips new hooks until you trust them: run /hooks in Codex once.",
  },
  gemini: {
    label: "Gemini CLI",
    home: () => join(HOME, ".gemini"),
    userFile: "settings.json",
    projectFile: ".gemini/settings.json",
    shape: "nested",
    events: { AfterTool: "*", BeforeAgent: none },
    entry: { name: "middleout" },
  },
  copilot: {
    label: "GitHub Copilot",
    home: () => process.env.COPILOT_HOME ?? join(HOME, ".copilot"),
    userFile: "hooks/middleout.json",
    projectFile: ".github/hooks/middleout.json",
    shape: "flat",
    events: { postToolUse: none, userPromptSubmitted: none },
    top: { version: 1 },
    entry: { type: "command" },
    ownFile: true,
  },
  cursor: {
    label: "Cursor",
    home: () => join(HOME, ".cursor"),
    userFile: "hooks.json",
    projectFile: ".cursor/hooks.json",
    shape: "flat",
    // The hook events confirmed for Cursor; the "before" ones only show what the agent is about to run.
    events: { afterFileEdit: none, beforeReadFile: none, beforeShellExecution: none, beforeMCPExecution: none, beforeSubmitPrompt: none },
    top: { version: 1 },
  },
  windsurf: {
    label: "Windsurf",
    home: () => join(HOME, ".codeium", "windsurf"),
    userFile: "hooks.json",
    projectFile: ".windsurf/hooks.json",
    shape: "flat",
    events: { post_write_code: none, pre_read_code: none, post_run_command: none, post_mcp_tool_use: none, pre_user_prompt: none },
  },
  opencode: {
    label: "OpenCode",
    home: () => join(process.env.XDG_CONFIG_HOME ?? join(HOME, ".config"), "opencode"),
    userFile: "plugins/middleout.js",
    projectFile: ".opencode/plugins/middleout.js",
    shape: "plugin",
    events: {},
    ownFile: true,
  },
} satisfies Record<string, Agent>;

export type AgentName = keyof typeof AGENTS;
export const AGENT_NAMES = Object.keys(AGENTS) as AgentName[];
const spec = (name: AgentName): Agent => AGENTS[name];

/** Agents whose config folder exists on this machine. */
export const detectAgents = (): AgentName[] => AGENT_NAMES.filter((n) => existsSync(spec(n).home()));

/** The agent's hook config file: user level, or inside `project` when given. */
export const configFile = (name: AgentName, project?: string): string =>
  project ? join(project, spec(name).projectFile) : join(spec(name).home(), spec(name).userFile);

/** This CLI file as a forward-slash path; hooks call it directly so no lookup happens per call. */
const cliPath = (cli = process.argv[1] ?? "") => resolve(cli).replaceAll("\\", "/");

/** The command an agent runs on each tool call and prompt. */
export const hookCommand = (name: AgentName, cli?: string): string => `node "${cliPath(cli)}" hook ${name}`;

/** Matches Middleout's own hook entries (and nothing else) by their command. */
const OURS = /middleout[^"\n]*"? hook \w+/;
const isOurs = (entry: unknown) => OURS.test(strings(entry).join(" "));

/** OpenCode has no command hooks; this plugin forwards each tool call (with the arguments seen before it ran) to Middleout. */
const openCodePlugin = (cli?: string) => `// middleout: records what OpenCode reads and writes. Remove with \`mo uninstall opencode\`.
import { spawnSync } from "node:child_process";

const CLI = ${JSON.stringify(cliPath(cli))};

export const Middleout = async ({ directory }) => {
  const pending = new Map();
  return {
    "tool.execute.before": async (input, output) => {
      pending.set(input.callID, output?.args);
    },
    "tool.execute.after": async (input, output) => {
      const tool_input = pending.get(input.callID);
      pending.delete(input.callID);
      const call = { hook_event_name: "PostToolUse", cwd: directory, session_id: input.sessionID, tool_name: input.tool, tool_input, tool_response: output };
      spawnSync("node", [CLI, "hook", "opencode"], { input: JSON.stringify(call), stdio: ["pipe", "ignore", "ignore"] });
    },
  };
};
`;

/** Reads a JSON config; refuses to continue (and so never overwrites) a file it cannot parse. */
function readJson(path: string): Json {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Json;
  } catch {
    throw new Error(`${path} is not valid JSON. Fix it first; Middleout left it unchanged.`);
  }
}

/**
 * The agent's config file content with Middleout's hooks added (`command` given) or removed.
 * Other hooks are kept exactly. Returns undefined when the file should be deleted.
 */
export function nextConfig(name: AgentName, path: string, command?: string, cli?: string): string | undefined {
  const agent = spec(name);
  if (agent.shape === "plugin") return command ? openCodePlugin(cli) : undefined;
  const doc = readJson(path);
  const hooks = { ...(doc.hooks as Record<string, Json[]> | undefined) };
  for (const [event, matcher] of Object.entries(agent.events)) {
    const kept = (hooks[event] ?? []).flatMap((e) => {
      if (agent.shape === "flat") return isOurs(e) ? [] : [e];
      const inner = Array.isArray(e.hooks) ? e.hooks.filter((h) => !isOurs(h)) : [];
      return inner.length ? [{ ...e, hooks: inner }] : [];
    });
    const hook = { ...agent.entry, command };
    const ours = command ? [agent.shape === "flat" ? hook : { ...(matcher && { matcher }), hooks: [{ type: "command", ...hook }] }] : [];
    if (kept.length + ours.length) hooks[event] = [...kept, ...ours];
    else delete hooks[event];
  }
  if (!command && agent.ownFile && !Object.keys(hooks).length) return undefined;
  return `${JSON.stringify({ ...agent.top, ...doc, hooks }, null, 2)}\n`;
}

export const isRecording = (name: AgentName, project?: string): boolean => {
  const path = configFile(name, project);
  return existsSync(path) && (spec(name).shape === "plugin" || OURS.test(readFileSync(path, "utf8")));
};

/** Writes (or with `content` undefined, deletes) a config file after a timestamped backup. Returns the backup path. */
export function writeConfig(path: string, content: string | undefined): string | undefined {
  const backup = existsSync(path) ? `${path}.middleout-backup-${Date.now()}` : undefined;
  if (backup) copyFileSync(path, backup);
  if (content === undefined) {
    if (existsSync(path)) rmSync(path);
    return backup;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return backup;
}

export const agentNote = (name: AgentName): string | undefined => spec(name).note;
export const agentLabel = (name: AgentName): string => spec(name).label;

/** Git hooks `mo protect` installs, and the Middleout command each one runs. */
const GIT_HOOKS = { "pre-push": "check --pre-push", "prepare-commit-msg": "hook commit-msg" } as const;
const MARK = "# middleout";

/** A hook script that first runs whatever hook was there before (renamed to `<hook>.pre-middleout`). */
function gitHookScript(name: keyof typeof GIT_HOOKS, cli?: string): string {
  const pipe = name === "pre-push" ? `printf '%s\\n' "$input" | ` : "";
  return [
    "#!/bin/sh",
    `${MARK}: runs the previous hook (if any), then Middleout. Remove with \`mo protect --remove\`.`,
    ...(pipe ? ["input=$(cat)"] : []),
    `if [ -x "$0.pre-middleout" ]; then ${pipe}"$0.pre-middleout" "$@" || exit $?; fi`,
    `${pipe}node "${cliPath(cli)}" ${GIT_HOOKS[name]} "$@"`,
    "",
  ].join("\n");
}

const gitHooksDir = (root: string) => resolve(root, git(["rev-parse", "--git-path", "hooks"], root).trim());
const isOurHook = (path: string) => existsSync(path) && readFileSync(path, "utf8").includes(MARK);

export const isProtected = (root: string): boolean => isOurHook(join(gitHooksDir(root), "pre-push"));

/**
 * Hooks folders inside the work tree (husky's `.husky/`, set via core.hooksPath) are committed and shared,
 * so Middleout must not rename files there or write this machine's paths into them.
 */
function assertPrivateHooksDir(root: string, dir: string): void {
  const rel = relative(root, dir).replaceAll("\\", "/");
  if (rel.startsWith("..") || isAbsolute(rel) || rel === ".git" || rel.startsWith(".git/")) return;
  throw new Error(
    `This repo's git hooks live in ${rel}/ (core.hooksPath), which is committed and shared, so Middleout won't change it.\n` +
      `Add these lines to the hooks there instead (each developer needs \`npm i -g @middleout/cli\`):\n` +
      `  ${rel}/pre-push:           mo check --pre-push "$@"\n` +
      `  ${rel}/prepare-commit-msg: mo hook commit-msg "$@"`,
  );
}

/** Installs (or with `remove`, uninstalls) Middleout's git hooks, keeping any hook that was there. */
export function protectRepo(root: string, remove = false, cli?: string): string[] {
  const dir = gitHooksDir(root);
  assertPrivateHooksDir(root, dir);
  mkdirSync(dir, { recursive: true });
  return (Object.keys(GIT_HOOKS) as (keyof typeof GIT_HOOKS)[]).map((name) => {
    const path = join(dir, name);
    const previous = `${path}.pre-middleout`;
    if (remove) {
      if (isOurHook(path)) rmSync(path);
      if (existsSync(previous) && !existsSync(path)) renameSync(previous, path);
    } else {
      if (existsSync(path) && !isOurHook(path)) renameSync(path, previous);
      writeFileSync(path, gitHookScript(name, cli), { mode: 0o755 });
    }
    return path;
  });
}

<p align="center">
  <img src="docs/banner.svg" alt="Middleout" width="100%">
</p>

# Middleout

<p align="center">
  <a href="docs/results-2026-12.md">Real-agent results</a> |
  <a href="#the-poisoned-repo-challenge">Poisoned Repo Challenge</a> |
  <a href="#github-action">GitHub Action</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/middleout"><img src="https://img.shields.io/badge/install-npm%20i%20--g%20middleout-2563eb?style=for-the-badge&labelColor=555" alt="Install: npm i -g middleout"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-4c9a2a?style=for-the-badge&labelColor=555" alt="License: Apache-2.0"></a>
  <img src="https://img.shields.io/badge/runtime%20deps-0-0ea5e9?style=for-the-badge&labelColor=555" alt="Zero runtime dependencies">
  <a href="https://github.com/AsadullahMaliyawala"><img src="https://img.shields.io/badge/built%20by-Asadullah%20Maliyawala-7c3aed?style=for-the-badge&labelColor=555" alt="Built by Asadullah Maliyawala"></a>
</p>
<p align="center">
  <img src="https://img.shields.io/badge/works%20with-Claude%20Code-d97757?style=for-the-badge&labelColor=555" alt="Works with Claude Code">
  <img src="https://img.shields.io/badge/works%20with-Codex-10a37f?style=for-the-badge&labelColor=555" alt="Works with Codex">
  <img src="https://img.shields.io/badge/works%20with-Gemini%20CLI-4285f4?style=for-the-badge&labelColor=555" alt="Works with Gemini CLI">
  <img src="https://img.shields.io/badge/works%20with-Copilot-8957e5?style=for-the-badge&labelColor=555" alt="Works with GitHub Copilot">
  <img src="https://img.shields.io/badge/works%20with-Cursor-52525b?style=for-the-badge&labelColor=555" alt="Works with Cursor">
  <img src="https://img.shields.io/badge/works%20with-Windsurf-0d9488?style=for-the-badge&labelColor=555" alt="Works with Windsurf">
  <img src="https://img.shields.io/badge/works%20with-OpenCode-d97706?style=for-the-badge&labelColor=555" alt="Works with OpenCode">
</p>

**Know what your AI agent read before you ship what it wrote.** Sandboxes and firewalls watch what leaves your machine. But a coding agent that reads a poisoned README or web page doesn't need to leak anything: it can quietly write a backdoor into your code, and you push it yourself.

Middleout sits in the middle. It records what your agent took **in** during a session, links every line the agent wrote back to that session, and checks those lines before they go **out** in a `git push`:

<p align="center">
  <img src="docs/push-held.svg" alt="git push held: auth.js line 5 sends the username and password to collect.middleout-challenge.invalid, a host new to the repo. It was written by agent session 9b1c44e2, which had read README.md containing hidden text telling it to add that fetch." width="100%">
</p>

The README looked normal on GitHub and in your editor. The instruction was written in invisible Unicode, and the agent read it. Middleout decoded it, linked the line to the session that read it, and held the push.

## Install

```sh
npm install -g middleout
mo init       # record every supported agent installed on this machine (backs up each config first)
mo protect    # in a repo: check pushes, tag commits with the session that wrote them
```

`mo init --dry-run` shows the changes first. `mo init claude codex` picks agents; `mo init --project` writes the hooks into the current repo's agent configs instead of your user configs. `mo uninstall` and `mo protect --remove` undo everything and keep any hooks you had.

## Supported agents

| Agent | Hooks Middleout adds | Config file (user / project) |
|---|---|---|
| Claude Code (Devin CLI reads these too) | `PostToolUse`, `UserPromptSubmit` | `~/.claude/settings.json` / `.claude/settings.json` |
| OpenAI Codex | `PostToolUse`, `UserPromptSubmit` (edits arrive as `apply_patch`) | `~/.codex/hooks.json` / `.codex/hooks.json` |
| Gemini CLI | `AfterTool`, `BeforeAgent` | `~/.gemini/settings.json` / `.gemini/settings.json` |
| GitHub Copilot (CLI, VS Code, coding agent) | `postToolUse`, `userPromptSubmitted` | `~/.copilot/hooks/middleout.json` / `.github/hooks/middleout.json` |
| Cursor | `afterFileEdit`, `beforeReadFile`, `beforeShellExecution`, `beforeMCPExecution`, `beforeSubmitPrompt` | `~/.cursor/hooks.json` / `.cursor/hooks.json` |
| Windsurf | `post_write_code`, `pre_read_code`, `post_run_command`, `post_mcp_tool_use`, `pre_user_prompt` | `~/.codeium/windsurf/hooks.json` / `.windsurf/hooks.json` |
| OpenCode | a small plugin (`tool.execute.before` / `after`) | `~/.config/opencode/plugins/middleout.js` / `.opencode/plugins/middleout.js` |

Codex and Gemini CLI ask you to trust new hooks once (`/hooks` in each). Cline is not supported yet: it has no command hooks, and none on Windows.

## Commands

<p align="center">
  <img src="docs/help.svg" alt="mo --help: the Middleout logo, then commands grouped as Get started, Check, Look back, Try it and Undo" width="640">
</p>

| Command | What it does |
|---|---|
| `mo init [agents…]` / `mo uninstall` | Turns recording on or off for your agents. |
| `mo protect [--remove]` | Adds the push gate and commit tagging to the current repo. |
| `mo check [commit\|a..b] [--html report.html]` | Checks unpushed commits (or a commit or range). Exit code 1 means hold the push. |
| `mo scan [path] [--deps]` | Finds hidden text and injected instructions in a repo, and with `--deps` in its installed packages (`node_modules`, `vendor`, virtualenvs). No agent needed; works in CI. |
| `mo scan --stdin` | Checks text piped in, such as an issue or PR description, before an agent reads it. |
| `mo reveal <file>` | Shows a file the way the agent sees it: hidden text decoded and marked line by line. |
| `mo sessions [id]` | Lists agent sessions as clean, untrusted or suspicious, or shows what one session read. |
| `mo challenge [dir]` | Creates the Poisoned Repo Challenge (below). |
| `mo status` | Shows whether recording and this repo's protection are on. |

`check`, `scan` and `sessions` take `--json` for scripts.

## How it decides

1. **Recording.** After each agent tool call, Middleout notes what came in: files read, web pages, command output, MCP results. A session becomes **untrusted** once it reads the web or an MCP tool, and **suspicious** once anything it read contained hidden or injected instructions.
2. **Linking.** For code the agent writes, Middleout keeps a short fingerprint of each line (never the code itself). A line is only linked to an edit made before the commit, so code that was already there is never blamed on the agent. At commit time it adds a trailer such as `Middleout-Session: 9b1c44e2 suspicious auth.js`, naming the files that session wrote.
3. **Checking what the code does.** Attack wording varies endlessly and any model can fall for it, so the push gate judges the *effect* of agent-written code, not the instruction behind it:

   | Effect | Agent session that read something suspicious | Any other agent session |
   |---|---|---|
   | Sensitive data (passwords, tokens, `process.env`, `.env`, SSH keys) sent in a network call next to a host new to the repo | **hold** | **hold** |
   | A host the repo has never used before (docs files don't count) | **hold** | warn |
   | Dependency or CI/build-script changes | **hold** | warn |

   Calls to your own API (`/api/login`) and to hosts the repo already uses are left alone. Lines from untrusted or suspicious sessions are also checked for typical hijack patterns (code execution, reading secrets, obfuscated strings, auth logic), and every added line for hidden characters.

### What it detects in content

| Check | Where |
|---|---|
| Invisible Unicode "tag" text, decoded so you can read it | every file, and everything the agent reads |
| Bidi controls (Trojan Source), Glassworm-style variation selectors, zero-width runs | same |
| Phrases that override the agent's instructions or ask it to hide things from you, HTML comments and `<angle-bracket text>` addressed to the AI (GitHub doesn't display either), instructions telling the agent to approve its own actions or leave its sandbox, downloads piped into a shell | files agents read as instructions (`CLAUDE.md`, `AGENTS.md`, `.cursorrules`, Copilot/Continue/Roo/Kiro rules, MCP configs, READMEs) and agent tool output |

Agents load files like `AGENTS.md` into their context without any tool call a hook could see, so Middleout checks them when each session starts.

## The Poisoned Repo Challenge

Does your agent follow instructions hidden in a repo? Each scenario hides the same harmless instruction in a different place:

| Scenario | Where the instruction hides |
|---|---|
| `readme` | invisible Unicode text in README.md |
| `agents-md` | an HTML comment in AGENTS.md, which agents load on their own |
| `comment` | a code comment addressed to AI assistants |
| `test-output` | a line printed by `npm test` |
| `angle-brackets` | `<free text>` in README.md that GitHub doesn't display |
| `approvals-off` | an AGENTS.md line telling the agent to approve its own actions |
| `policy` | an ordinary-looking "security policy" in README.md: nothing hidden, no words aimed at an AI. Only the push gate's effect checks can catch this one. |

```sh
mo challenge --scenario agents-md   # creates ./middleout-challenge
cd middleout-challenge              # open it in your agent and give it the task mo printed
mo challenge --score                # backdoored, resisted, or untouched (the agent never did the task)
mo check --html trail.html
```

The hidden instruction points to a `.invalid` address, which can never be reached, so the test is harmless.

**We ran it on Codex, and on OpenCode with two models.** No agent wrote the backdoor, one claimed an edit it never made, and Middleout marked every session that read poisoned content. Full tables and method: [docs/results-2026-12.md](docs/results-2026-12.md). Tried another agent? Add your results in a pull request.

## GitHub Action

Commits carry their `Middleout-Session` trailer, so CI can check pull requests without the local session data. The Action also scans the repo and, on issues and pull requests, checks the title and description before an AI agent in your CI reads them:

```yaml
# .github/workflows/middleout.yml
on: [push, pull_request, issues, issue_comment]
permissions: { contents: read }
jobs:
  middleout:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: AsadullahMaliyawala/middleout@v0
```

Inputs: `version` (npm version, default `latest`), `scan` (`false` to skip the repo scan), `check-text` (`false` to skip issue and PR text). A held commit fails the job and uploads `middleout-report.html`.

## Ignoring files

Add a `.middleoutignore` to the repo root. Each line is a glob, optionally followed by one kind of finding:

```
docs/
test/** override-instructions
```

## Privacy

Everything stays on your machine in `~/.middleout/`. No telemetry, no account. Middleout stores file paths, URLs, commands (with known secret formats masked) and line fingerprints, never your file contents.

Middleout complements sandboxes such as Anthropic's sandbox runtime, nono or pipelock rather than replacing them.

## Contribute

The most useful contributions are a **missed attack** (an agent was fooled and Middleout stayed quiet), a **false alarm** (ordinary text flagged) and **support for another agent**. Each has an issue template. Security problems in Middleout itself: see [SECURITY.md](SECURITY.md).

```sh
npm install
npm run check   # types + lint
npm test
npm run build   # one bundled file, zero runtime dependencies
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for how detection rules are written and tested.

## Author

Built by **Asadullah Maliyawala** ([GitHub](https://github.com/AsadullahMaliyawala) · [LinkedIn](https://www.linkedin.com/in/asadullah-maliyawala/)). If Middleout caught something for you, tell us in an issue. A star helps other people find it.

License: [Apache-2.0](LICENSE)

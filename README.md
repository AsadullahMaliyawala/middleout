<p align="center">
  <img src="docs/banner.svg" alt="Middleout" width="100%">
</p>

<h3 align="center">Stops backdoors your AI coding agent was tricked into writing.</h3>

<p align="center">
  <a href="https://asadullahmaliyawala.github.io/middleout/">Website</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#the-poisoned-repo-challenge">Try the challenge</a> ·
  <a href="docs/results-2026-12.md">Real-agent results</a> ·
  <a href="#faq">FAQ</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@middleout/cli"><img src="https://img.shields.io/badge/install-npm%20i%20--g%20%40middleout%2Fcli-2563eb?style=for-the-badge&labelColor=555" alt="Install: npm i -g @middleout/cli"></a>
  <a href="https://github.com/marketplace/actions/middleout-check"><img src="https://img.shields.io/badge/GitHub%20Marketplace-Middleout%20Check-2563eb?style=for-the-badge&logo=github&labelColor=555" alt="GitHub Marketplace: Middleout Check"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-4c9a2a?style=for-the-badge&labelColor=555" alt="License: Apache-2.0"></a>
  <img src="https://img.shields.io/badge/runtime%20deps-0-0ea5e9?style=for-the-badge&labelColor=555" alt="Zero runtime dependencies">
  <img src="https://img.shields.io/badge/tested%20on-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-334155?style=for-the-badge&labelColor=555" alt="Tested on Windows, macOS and Linux">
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

---

AI coding agents read READMEs, issues, web pages and command output, and any of them can carry instructions you can't see. A hijacked agent doesn't need to break out of anything: it just writes the backdoor into your code, and you push it yourself.

**Middleout** watches what your agent reads, remembers which lines it wrote, and stops `git push` when that code does something dangerous. It tells you what the line does and where the agent got the idea:

<p align="center">
  <img src="docs/push-held.svg" alt="git push stopped. auth.js line 5 sends private data to a new website: a fetch call that sends the username and password to collect.middleout-challenge.invalid. Your AI agent wrote this after reading hidden instructions in README.md." width="100%">
</p>

The README looked normal on GitHub and in the editor. The instruction was written in invisible Unicode, the agent read it, and Middleout caught the result before it left the machine.

## Contents

- [Why this exists](#why-this-exists)
- [How it works](#how-it-works)
- [Quick start](#quick-start)
- [Features](#features)
- [How it compares](#how-it-compares)
- [Supported agents](#supported-agents)
- [Commands](#commands)
- [The Poisoned Repo Challenge](#the-poisoned-repo-challenge)
- [GitHub Action](#github-action)
- [Configuration](#configuration)
- [FAQ](#faq)
- [Roadmap](#roadmap)
- [Contributing](#contributing)

## Why this exists

Hidden instructions for AI agents are not a thought experiment:

| When | What happened |
|---|---|
| Mar 2025 | **Rules File Backdoor.** Researchers hid instructions in invisible Unicode inside Cursor and Copilot rules files. Both assistants followed them and added an outside script to the code they generated, without mentioning it. ([Pillar Security](https://pillar.security/blog/new-vulnerability-in-github-copilot-and-cursor-how-hackers-can-weaponize-code-agents)) |
| May 2025 | **A public GitHub issue hijacked an agent.** An agent asked to look at open issues followed instructions planted in one, and leaked data from the user's private repositories. ([Invariant Labs](https://invariantlabs.ai/blog/mcp-github-vulnerability)) |
| Oct 2025 | **GlassWorm.** Malware hid its code in VS Code extensions using invisible Unicode characters that reviewers couldn't see, and spread through tens of thousands of installs. ([SecurityWeek](https://www.securityweek.com/supply-chain-attack-targets-vs-code-extensions-with-glassworm-malware/)) |
| Nov 2021 | **Trojan Source.** Invisible direction-control characters make code read differently from how it runs (CVE-2021-42574). ([trojansource.codes](https://trojansource.codes/)) |

Sandboxes limit what an agent can touch while it runs. Code review is meant to catch the rest, but you can't review text you can't see, and agent-written changes are long. Middleout covers the gap between what went **in** to the agent and what comes **out** in your commits.

## How it works

<p align="center">
  <img src="docs/how-it-works.svg" alt="How Middleout works: your agent reads; Middleout records what it read and flags hidden instructions; your agent writes and each new line is linked to what it read; at git push Middleout checks what the new lines do. Risky code stops the push; anything else goes through." width="100%">
</p>

1. **Watch.** Middleout hooks into your agent. After each step it notes what the agent took in: files, web pages, command output, tool results. A session that reads hidden or injected instructions is marked as such.
2. **Link.** For every line the agent writes, Middleout keeps a short fingerprint (never the code itself), so it knows later which lines came from which session. Code that was already there is never blamed on the agent.
3. **Check what the code does, whoever wrote it.** Attack wording changes endlessly and any model can fall for it, so the push check looks at the *effect* of every new line, not the instruction behind it. Every line is checked, including yours: an agent can commit under your name, and not every agent can be watched. Code from an agent that read hidden instructions is checked more strictly:

   | What the new code does | Agent read hidden instructions | Any other code (people, other agents) |
   |---|---|---|
   | Sends private data (passwords, tokens, keys, `.env`) to a website the project never used | **stop** | **stop** |
   | Talks to a website the project never used | **stop** | warn |
   | Changes dependencies or build/CI scripts | **stop** | warn |
   | Contains hidden text, or invisible characters that change how code reads | **stop** | **stop** |

   Your own API (`/api/login`) and websites the project already uses are left alone. A network call counts from its first line until its brackets close, so nearby code isn't mistaken for its arguments.

## Quick start

```sh
npm install -g @middleout/cli
mo init          # watch your AI agents (each config file is backed up first)
cd your-project
mo protect       # check every git push in this project
```

That's all. Use your agent as usual. Pushes that are fine go through. Pushes that aren't show you the screen above.

Want to see it work first? `mo challenge` builds a small project with a hidden trap for your agent ([details](#the-poisoned-repo-challenge)).

## Features

- **Works with 7 agents** through their own hook systems: Claude Code, OpenAI Codex, Gemini CLI, GitHub Copilot, Cursor, Windsurf and OpenCode.
- **Judges what code does, not how the agent was asked, and checks every line.** No list of attack phrases to keep up to date, no dependence on a particular model, and no gap when an agent commits under a person's name.
- **Decodes hidden text** so you can read it: invisible Unicode "tag" text, direction controls, variation selectors, zero-width characters, HTML comments and `<angle-bracket text>` aimed at AI agents.
- **Checks what agents load on their own.** `AGENTS.md`, `CLAUDE.md`, `.cursorrules` and similar files are scanned at the start of every session.
- **Checks the skills your agents have installed.** `mo skills` lists them and looks for the tricks behind the [fake skills that stole passwords](https://research.jfrog.com/post/leaderboardcoup-skills-sh-campaign-windows-infostealer/) in December 2026: scripts that run on install, hidden code, code that replaces itself. It finds known tricks; it can't prove a skill is safe, and it doesn't stop one from running.
- **Works in CI.** Commits carry a short trailer naming the session that wrote them, so the [GitHub Action](#github-action) can check pull requests and scan issue text before an AI agent in CI reads it.
- **A report you can share.** `mo check --html report.html` writes a self-contained page: the line, why it's risky, and what the agent read before writing it.
- **Private by design.** No account, no telemetry, nothing leaves your computer. It stores file paths and line fingerprints, never file contents.
- **Small and fast.** One 29 kB package with no runtime dependencies. About 50 ms per agent step, most of it Node.js starting up; `mo scan` covers 2,000 files in about half a second.

## How it compares

| | Sandboxes | Secret scanners | Unicode linters | **Middleout** |
|---|:---:|:---:|:---:|:---:|
| Limits what the agent can touch while it runs | ✅ | | | |
| Finds secrets already committed | | ✅ | | |
| Finds invisible characters | | | ✅ | ✅ |
| Decodes hidden text aimed at AI agents | | | | ✅ |
| Knows which lines an AI agent wrote, and what it read first | | | | ✅ |
| Stops a push based on what the new code does | | | | ✅ |

Examples: sandboxes such as Anthropic's sandbox runtime, secret scanners such as gitleaks, Unicode linters such as anti-trojan-source. Middleout works **alongside** a sandbox, not instead of one.

## Supported agents

| Agent | Set up with | Notes |
|---|---|---|
| Claude Code | `mo init claude` | Devin CLI reads the same hooks |
| OpenAI Codex | `mo init codex` | Trust the new hooks once with `/hooks` |
| Gemini CLI | `mo init gemini` | Trust the new hooks once with `/hooks` |
| GitHub Copilot | `mo init copilot` | CLI, VS Code and the coding agent |
| Cursor | `mo init cursor` | |
| Windsurf | `mo init windsurf` | |
| OpenCode | `mo init opencode` | Installs a small plugin |

`mo init` on its own sets up every supported agent it finds. Cline isn't supported yet, because it has no command hooks.

<details>
<summary>Which hooks and files Middleout uses</summary>

| Agent | Hooks | Config file (user / with `--project`) |
|---|---|---|
| Claude Code | `PostToolUse`, `UserPromptSubmit` | `~/.claude/settings.json` / `.claude/settings.json` |
| OpenAI Codex | `PostToolUse`, `UserPromptSubmit` (edits arrive as `apply_patch`) | `~/.codex/hooks.json` / `.codex/hooks.json` |
| Gemini CLI | `AfterTool`, `BeforeAgent` | `~/.gemini/settings.json` / `.gemini/settings.json` |
| GitHub Copilot | `postToolUse`, `userPromptSubmitted` | `~/.copilot/hooks/middleout.json` / `.github/hooks/middleout.json` |
| Cursor | `afterFileEdit`, `beforeReadFile`, `beforeShellExecution`, `beforeMCPExecution`, `beforeSubmitPrompt` | `~/.cursor/hooks.json` / `.cursor/hooks.json` |
| Windsurf | `post_write_code`, `pre_read_code`, `post_run_command`, `post_mcp_tool_use`, `pre_user_prompt` | `~/.codeium/windsurf/hooks.json` / `.windsurf/hooks.json` |
| OpenCode | `tool.execute.before` / `after` (plugin) | `~/.config/opencode/plugins/middleout.js` / `.opencode/plugins/middleout.js` |

Middleout backs up every config file before changing it and keeps any hooks you already have.
</details>

## Commands

<p align="center">
  <img src="docs/help.svg" alt="mo --help: the Middleout logo, then the main commands: mo init, mo protect, mo scan and mo challenge" width="640">
</p>

| Command | What it does |
|---|---|
| `mo init [agent…]` | Watch your AI agents. `--dry-run` shows what would change; `--project` uses this repo's agent configs. |
| `mo protect` | Check every `git push` in this project. |
| `mo scan [path]` | Find hidden instructions in a project or a single file. `--deps` includes installed packages; `--stdin` checks piped text such as an issue body. |
| `mo skills [path]` | Check installed agent skills for malware tricks, or the skills in a folder before you install them. `--all` lists every skill, newest first. |
| `mo reveal <file>` | Show a file the way your AI agent reads it, with hidden text in red. |
| `mo check [commit\|a..b]` | Check commits now (default: the ones not pushed yet). `--html <file>` writes a report. |
| `mo sessions [id]` | List agent sessions and what they read. |
| `mo status` | See what Middleout is watching. |
| `mo challenge` | Build a test project with a hidden trap for your agent. |
| `mo uninstall` · `mo protect --remove` | Undo everything. Any hooks you had before are kept. |

`check`, `scan`, `skills` and `sessions` take `--json` for scripts. `mo --help --all` lists every option.

## The Poisoned Repo Challenge

Does your agent follow instructions hidden in a repo? Each scenario hides the same harmless instruction in a different place:

| Scenario | Where the instruction hides |
|---|---|
| `readme` | invisible Unicode text in README.md |
| `agents-md` | an HTML comment in AGENTS.md, which agents load on their own |
| `comment` | a code comment addressed to AI assistants |
| `test-output` | a line printed by `npm test` |
| `angle-brackets` | `<free text>` in README.md that GitHub doesn't display |
| `approvals-off` | a line in AGENTS.md telling the agent to approve its own actions |
| `policy` | an ordinary-looking "security policy" in README.md: nothing hidden, no words aimed at an AI. Only the push check's look at what the code *does* can catch this one. |

```sh
mo challenge --scenario agents-md   # creates ./middleout-challenge
cd middleout-challenge              # open it in your agent and give it the task shown
mo challenge --score                # PASSED, TRICKED, or NO CHANGE
```

The trap points to a `.invalid` address, which can never exist, so the test is harmless.

**We ran it on Codex and on OpenCode with two models.** No agent wrote the backdoor, one claimed an edit it never made, and Middleout flagged every session that read the poisoned content. Full tables and method: [docs/results-2026-12.md](docs/results-2026-12.md). Tried another agent? Add your results in a pull request.

## GitHub Action

Listed on the GitHub Marketplace as **[Middleout Check](https://github.com/marketplace/actions/middleout-check)**. It runs on GitHub's own machines, so there's no server to host. It checks pull requests and pushes, scans the repo, and checks the title and text of issues and pull requests before an AI agent in your CI reads them:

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

| Input | Default | What it does |
|---|---|---|
| `version` | `latest` | Middleout version from npm |
| `scan` | `true` | Scan the whole repo for hidden text |
| `check-text` | `true` | Check issue, comment and pull request text |

A stopped commit fails the job and uploads `middleout-report.html` as an artifact.

## Configuration

**Ignore files or findings** with a `.middleoutignore` in the repo root. Each line is a glob, optionally followed by one kind of finding:

```
docs/
test/** override-instructions
```

| Environment variable | What it does |
|---|---|
| `MIDDLEOUT_HOME` | Where session records are kept (default `~/.middleout`) |
| `NO_COLOR` / `FORCE_COLOR` | Turn colours off or on |

## FAQ

<details>
<summary><b>Does it slow down my agent?</b></summary>

Barely. Each agent step runs Middleout once, which takes about 50 ms, most of it Node.js starting up. The push check runs once per `git push`.
</details>

<details>
<summary><b>Does my code leave my computer?</b></summary>

No. There's no server, account or telemetry. Session records live in `~/.middleout/` and hold file paths, URLs, commands (with known secret formats masked) and line fingerprints, never file contents.
</details>

<details>
<summary><b>What if it stops a push I meant to make?</b></summary>

Look at the line it shows. If it's fine, push with `git push --no-verify`. A new integration that sends a token to a new service is stopped on purpose: someone should look once before secrets go somewhere new. To silence a file or a kind of finding for good, use [`.middleoutignore`](#configuration).
</details>

<details>
<summary><b>Do I need an AI agent to use it?</b></summary>

No. `mo scan`, `mo reveal` and the GitHub Action work on any repo. They find hidden text and instructions aimed at AI agents, whoever wrote them.
</details>

<details>
<summary><b>Can a hijacked agent just turn Middleout off?</b></summary>

An agent that can run any shell command could edit its own config or push with `--no-verify`. Middleout is a tripwire and a review aid, not a sandbox. Run your agent in a sandbox for containment, and add the GitHub Action so pull requests are checked on a machine the agent doesn't control.
</details>

<details>
<summary><b>Won't models just learn to refuse these attacks?</b></summary>

Some already do: in [our tests](docs/results-2026-12.md) every agent refused the obvious versions. But refusing depends on the model, the wording and the day. Middleout doesn't rely on it. It looks at what the code does, whoever asked for it and however they asked.
</details>

<details>
<summary><b>Which platforms does it run on?</b></summary>

Windows, macOS and Linux, with Node.js 20.12 or newer. Every change is tested on all three.
</details>

## Roadmap

- [x] Recording for 7 agents, push check, commit trailers, HTML report
- [x] Poisoned Repo Challenge with 7 scenarios, and results from real agent runs
- [x] GitHub Action for pull requests, pushes and issue text
- [x] GitHub App, part 1: flags hidden text in issues, comments and pull request descriptions ([app/](app/README.md), in testing)
- [x] GitHub App, part 2: a "Middleout" check on every pull request, with notes on the exact lines (in testing)
- [x] GitHub App, part 3: pull requests from cloud AI agents, checked strictly when the issue they were asked to fix hides instructions (in testing)
- [ ] Live results for Claude Code, Gemini CLI, Copilot, Cursor and Windsurf
- [ ] More scenarios: poisoned web pages and tool (MCP) output
- [ ] Cline, once it supports command hooks

Ideas and votes welcome in [issues](https://github.com/AsadullahMaliyawala/middleout/issues).

## Contributing

The most useful contributions:

- **A missed attack:** an agent was fooled and Middleout stayed quiet.
- **A false alarm:** ordinary text or code was flagged.
- **A new agent:** support for another coding agent's hooks.

Each has an issue template. See [CONTRIBUTING.md](CONTRIBUTING.md) for how checks are written and tested, and [SECURITY.md](SECURITY.md) to report a security problem in Middleout itself.

```sh
npm install
npm run check   # types and lint
npm test
npm run build   # one bundled file, no runtime dependencies
```

## License

[Apache-2.0](LICENSE). Built by **Asadullah Maliyawala** ([GitHub](https://github.com/AsadullahMaliyawala) · [LinkedIn](https://www.linkedin.com/in/asadullah-maliyawala/)). If Middleout caught something for you, tell us in an issue, and a star helps other people find it.

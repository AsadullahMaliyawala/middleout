# Changelog

## 0.3.0 (2026-12-24)

- **`mo skills`** checks the agent skills installed for you and your project, or any folder of skills, for the tricks used by the fake skills on skills.sh in December 2026: scripts that run on install, hidden code that gets unpacked and run, code that replaces itself, and antivirus exclusions. `--all` lists every skill, newest first.
- `mo scan` and the GitHub Action check skills inside a project the same way.

## 0.2.2 (2026-12-07)

- `mo scan` takes a single file too (`mo scan README.md`) and checks it the way `mo reveal` shows it. It used to stop with "not a directory".

## 0.2.1 (2026-12-07)

- A website that explains Middleout from start to finish: https://asadullahmaliyawala.github.io/middleout/
- An [`llms.txt`](https://asadullahmaliyawala.github.io/middleout/llms.txt) on the website, so AI assistants and agents can read what Middleout does and how to set it up.
- `mo protect` says what it now does: checks every new line, and knows which ones AI agents wrote.
- The GitHub Action is now called **Middleout Check**, so it can be listed on the GitHub Marketplace. Workflows keep using `AsadullahMaliyawala/middleout@v0`; nothing changes for them.

## 0.2.0 (2026-12-05)

- **Every line is checked**, whoever wrote it: an agent can commit under a person's name. Code from an agent that read hidden instructions is still checked more strictly.
- **Fewer false alarms:** network calls are followed until their brackets close, calls to the project's own API never count as outbound, and only dependency entries in `package.json` count as dependency changes.
- **GitHub App** (in testing, `app/`): flags hidden text in issues and comments, checks every pull request with notes on the exact lines, and checks pull requests from cloud AI agents strictly when the issue they fix hides instructions.

## 0.1.0 (2026-12-05)

First release.

- **Recording** for Claude Code, OpenAI Codex, Gemini CLI, GitHub Copilot, Cursor, Windsurf and OpenCode (`mo init`, user or `--project` level). Instruction files agents load on their own (AGENTS.md, CLAUDE.md, …) are checked when each session starts.
- **Push gate** (`mo protect`, `mo check`): links every line an agent wrote to its session and holds pushes on what the code *does*: sensitive data sent to a host new to the repo, new hosts, dependency and CI changes, plus hijack patterns after untrusted reads. `--html` writes an attack-trail report. Commits get a `Middleout-Session` trailer so CI can check pull requests.
- **Scanning**: `mo scan` (repo), `--deps` (installed packages), `--stdin` (issue and PR text before a CI agent reads it), `mo reveal <file>` (a file as the agent sees it).
- **Detects** invisible Unicode tag text (decoded), bidi controls, Glassworm-style variation selectors, zero-width characters inside identifiers, HTML comments and angle-bracket text addressed to an AI, instructions to skip approvals, override and hide-from-user phrases, downloads piped into a shell.
- **Poisoned Repo Challenge** with seven scenarios, scored as backdoored, resisted or untouched.
- **GitHub Action** for pull requests, pushes and issue text; uploads the attack-trail report when it holds a push.
- **Plain-English output**: every result says what happened, why, and what to do; `mo --help` shows the four main commands (`--all` for the rest); plain text when piped or with `NO_COLOR`.

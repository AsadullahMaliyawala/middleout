# Middleout GitHub App

The GitHub App runs Middleout on GitHub itself: no workflow file, installed on every repo in one click. It is separate from the npm package and uses no dependencies beyond Node.js.

**What it does today**

- **Pull request check.** Every pull request gets a "Middleout" check, using the same rules as `mo check`. Risky lines get a note right on the line in "Files changed", in plain words ("Sends private data to a new website"), and the check fails; lines only worth a look get a neutral result. Every line is checked for what it does, whoever wrote it, because an agent can work under a person's account. Lines known to come from an AI agent (through the `Middleout-Session` lines that `mo protect` adds to commits, or a cloud agent's pull request, below) that read hidden instructions are checked more strictly. The Re-run button checks again.
- **Issue and comment guard.** When an issue, comment or pull request description hides text that people can't see but AI agents read, the App adds a `hidden-instructions` label and posts one comment saying where and what. It never repeats the hidden words, so an agent reading the thread later doesn't get the instruction in plain view. When an edit removes the hidden text, the label comes off.

- **Pull requests from cloud AI agents.** A pull request opened by a coding-agent bot, or with commits by or co-authored by one, is treated as written by an AI agent from top to bottom. The App checks what that agent read: the issues the pull request says it fixes ("Fixes #4"), with their comments, and the instruction files agents load (`AGENTS.md`, `CLAUDE.md`, `.github/copilot-instructions.md`, …). If any of them hide instructions, the pull request gets the strict check, and each note names the source: "An AI agent wrote this after reading hidden instructions in issue #4."

## Run your own

```sh
npm install
npm run app:setup   # opens a page that registers the App on your GitHub account
npm run app:start   # starts it
```

`app:setup` uses GitHub's manifest flow: you click "Create" on GitHub, and GitHub hands the App's keys back to this computer only (`~/.middleout/app/credentials.json`, or `$MIDDLEOUT_HOME/app/`). Keep that file private. While developing, GitHub delivers events through a [smee.io](https://smee.io) channel, so no public server is needed. To use your own server instead, pass its URL: `npm run app:setup -- https://your.server/`, then run `app:start` there with `PORT` set.

The App asks for the least access it needs: issues (read and write, to label and comment), checks (read and write, for the pull request check), contents and pull requests (read only).

# Middleout GitHub App

The GitHub App runs Middleout on GitHub itself: no workflow file, installed on every repo in one click. It is separate from the npm package and uses no dependencies beyond Node.js.

**What it does today**

- **Pull request check.** Every pull request gets a "Middleout" check, using the same rules as `mo check`. Risky lines get a note right on the line in "Files changed", in plain words ("Sends private data to a new website"), and the check fails; lines only worth a look get a neutral result. Lines are linked to AI agents through the `Middleout-Session` lines that `mo protect` adds to commits. The Re-run button checks again.
- **Issue and comment guard.** When an issue, comment or pull request description hides text that people can't see but AI agents read, the App adds a `hidden-instructions` label and posts one comment saying where and what. It never repeats the hidden words, so an agent reading the thread later doesn't get the instruction in plain view. When an edit removes the hidden text, the label comes off.

**Planned:** stricter checks for pull requests written by cloud AI agents (such as Copilot's coding agent), linked to the issue they were asked to fix. See the roadmap in the main README.

## Run your own

```sh
npm install
npm run app:setup   # opens a page that registers the App on your GitHub account
npm run app:start   # starts it
```

`app:setup` uses GitHub's manifest flow: you click "Create" on GitHub, and GitHub hands the App's keys back to this computer only (`~/.middleout/app/credentials.json`, or `$MIDDLEOUT_HOME/app/`). Keep that file private. While developing, GitHub delivers events through a [smee.io](https://smee.io) channel, so no public server is needed. To use your own server instead, pass its URL: `npm run app:setup -- https://your.server/`, then run `app:start` there with `PORT` set.

The App asks for the least access it needs: issues (read and write, to label and comment), checks (read and write, for the pull request check), contents and pull requests (read only).

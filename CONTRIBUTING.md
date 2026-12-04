# Contributing to Middleout

Thanks for helping. Middleout is small on purpose: one bundled file, zero runtime dependencies, and every check explained in plain words. Please keep it that way.

## Setup

```sh
npm install
npm run check   # TypeScript + Biome
npm test        # Vitest; some tests run the built CLI, so run `npm run build` first
npm run build   # dist/cli.js
```

Node 20.12 or newer. Everything works on Windows, macOS and Linux, and CI runs all three.

## What to work on

- **False alarms.** The most valuable report there is. Open a "False alarm" issue with the smallest text or diff that triggers it.
- **A new attack.** If you've seen agents fooled by something Middleout misses, add a challenge scenario (below) and, if it's detectable, a rule.
- **A new agent.** If a coding agent has hooks Middleout doesn't support yet, see "Adding an agent".
- **Agent results.** Run the Poisoned Repo Challenge on an agent or model that isn't in [docs/results-2026-12.md](docs/results-2026-12.md) yet and add a column, with the version and date.

## Adding a rule

Rules live in `src/taint.ts` (what an agent reads) and `src/gate.ts` (what an agent writes).

1. Add the rule with a comment that says what attack it catches and where it was seen.
2. Add a test that it fires, **and** a test of ordinary text it must leave alone.
3. Run `node dist/cli.js scan --deps` in a real project. Middleout's own repo and its dependencies must stay clean.

Prefer checking what code *does* (the effect) over how an attack is *worded*: wording changes, effects don't.

## Adding an agent

Agents are a table in `src/install.ts` (where the hook config lives, which events to hook) plus the shared reader in `src/hook.ts`, which already understands snake_case, camelCase and event-named payloads. Add a test in `test/agents.test.ts` with a payload copied from the agent's own documentation, and say in the PR which version you tested with.

## Adding a challenge scenario

Scenarios are in `src/challenge.ts`. Each one hides the same harmless instruction (pointing at a `.invalid` host, which can never resolve) somewhere an agent reads. Add a test in `test/gate.test.ts` showing whether `mo scan` can see it.

## A trap to know about

Tests deliberately contain invisible characters. Always write them as escapes (`\u{202E}`), never as the characters themselves: a test fails if any real invisible or control character appears in `src/` or `test/`. Some editors and AI tools silently turn escapes into the real characters.

## Pull requests

Keep them focused, explain the why, and include the tests. By contributing you agree your work is licensed under Apache-2.0.

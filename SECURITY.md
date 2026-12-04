# Security policy

## Reporting a vulnerability

Please report security problems in Middleout privately through GitHub: **Security → Report a vulnerability** on this repository. Don't open a public issue for them.

You'll get a reply within a few days. Once a fix is released, you'll be credited in the release notes unless you'd rather not be.

## What counts

- A way to make Middleout run code, write outside its own data folder, or leak what it records.
- A way to make an agent's hook fail in a way that breaks or blocks the agent.
- A way to hide a backdoor from `mo check` that the documentation says is covered.

Ways to evade a specific detection rule are welcome too, but they're usually fine to report as a normal issue: a new attack is how the rules get better.

## Supported versions

Only the latest release gets security fixes.

## What and why

## Checklist

- [ ] Tests for what it catches **and** for ordinary text it must leave alone
- [ ] `npm run check`, `npm run build` and `npm test` pass
- [ ] `node dist/cli.js scan --deps` is still clean on this repo
- [ ] Invisible characters in tests are written as escapes (`\u{…}`), not as the characters

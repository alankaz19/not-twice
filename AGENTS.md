# Working in this repository

- `not-twice.mjs` is the whole tool: one file, no dependencies. Keep it that way.
- Run `node --test` before you finish. Every behaviour in the README has a test in `test/`.
- When the maintainer corrects a pattern in code you wrote, add a rule for it to `not-twice.config.mjs`
  with the line you wrote as the `bad` example, then run `node not-twice.mjs test`.

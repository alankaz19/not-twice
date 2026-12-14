# not-twice

[![test](https://github.com/alankaz19/not-twice/actions/workflows/test.yml/badge.svg)](https://github.com/alankaz19/not-twice/actions/workflows/test.yml)

You correct your coding agent. A week later it makes the same mistake. You add a line to `AGENTS.md`.
It still happens, because prose is a suggestion.

`not-twice` turns the correction into a check:

- **It only looks at lines you add.** The 3,000 places where the old code already breaks the rule do
  not block anyone. You can adopt a rule today, in a legacy codebase, without a clean-up project.
- **Every rule carries its own test.** A rule must catch its `bad` example and let its `good` example
  through, or the tool refuses to run. A rule cannot silently rot into matching nothing.
- **The agent fixes its own violation.** Wired in as a Stop hook, it hands the violation back to
  Codex or Claude Code before the turn ends. You never see the mistake.

One file, no dependencies, Node 20+.

## Quick start

Create `not-twice.config.mjs` at the root of your repository:

```js
export default [
  {
    id: 'no-float-money',
    files: /\.java$/,
    match: /\b(float|double)\s+\w*(price|amount|total)\w*/i,
    message: 'Money is BigDecimal here. float and double lose cents.',
    bad: ['double totalAmount = 0;'],
    good: ['BigDecimal totalAmount = BigDecimal.ZERO;'],
  },
]
```

Install it from GitHub (it is not on npm yet) and run it:

```sh
npm install -g github:alankaz19/not-twice

not-twice          # check the lines added since the default branch
not-twice test     # check that every rule matches its own examples
```

In a Node project you can make it a dev dependency instead, `npm install -D github:alankaz19/not-twice`,
and call it as `npx not-twice`.

```text
src/Invoice.java:42  no-float-money
  double totalAmount = 0;
  -> Money is BigDecimal here. float and double lose cents.

not-twice: 1 violation in the lines added since origin/HEAD
```

## Write a rule

| Field | | |
|---|---|---|
| `id` | required | short name, shown in reports and used to ignore a line |
| `match` | required | a JavaScript `RegExp`, tested against each added line |
| `message` | required | what to do instead. The agent reads this, so say how to fix it, not only what is wrong |
| `bad` | required | lines the rule must catch. Start with the line that prompted the rule |
| `good` | optional | lines the rule must leave alone. Add one whenever you hit a false positive |
| `files` | optional | a `RegExp` on the path (forward slashes); without it the rule applies to every file |

A few rules of the kind a general linter does not ship, because they are about your project:

```js
// layering: controllers go through a service
{ id: 'controller-no-db', files: /controllers\//, match: /from ['"].*\/db\//,
  message: 'Controllers call a service, the service talks to the database.',
  bad: ["import { users } from '../db/users'"], good: ["import { listUsers } from '../services/users'"] },

// production runs an older database than your laptop
{ id: 'no-string-agg', files: /\.sql$/, match: /\bstring_agg\s*\(/i,
  message: 'Production is SQL Server 2014: STRING_AGG does not exist there. Use FOR XML PATH.',
  bad: ['SELECT STRING_AGG(name, ",") FROM t'] },

// ticket numbers rot, the reason does not
{ id: 'no-ticket-in-comment', match: /(\/\/|#|\*).*\b[A-Z]{2,}-\d+\b/,
  message: 'Say why in the comment. The ticket number belongs in the commit message.',
  bad: ['// PROJ-1234'], good: ['// retry: the gateway drops the first request after a deploy'] },
```

To let one line through, end it with a comment that names the rule and the reason:

```java
double amountInTwd = rate * usd; // not-twice-ignore no-float-money display only, never stored
```

## Run it

**As an agent Stop hook.** When the agent is about to finish and an added line breaks a rule, the hook
exits 2 with the violations on stderr. The agent reads them and keeps working. It gets one such
chance per turn, so a rule it cannot satisfy does not loop forever.

Codex CLI, in `.codex/hooks.json` (review it once with `/hooks`):

```json
{ "hooks": { "Stop": [ { "hooks": [ { "type": "command", "command": "not-twice --hook", "timeout": 60 } ] } ] } }
```

Claude Code, in `.claude/settings.json`:

```json
{ "hooks": { "Stop": [ { "hooks": [ { "type": "command", "command": "not-twice --hook" } ] } ] } }
```

**As a git hook.** In `.git/hooks/pre-push`:

```sh
#!/bin/sh
exec not-twice
```

**In CI.** A hook can be skipped, a required check cannot:

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0          # the merge base needs history
- uses: alankaz19/not-twice@v0
```

Violations show up as annotations on the pull request's diff.

## Let the agent write the rules

Add this to your `AGENTS.md` or `CLAUDE.md`:

```markdown
When I correct a pattern in code you wrote, add a rule for it to `not-twice.config.mjs`.
Use the line you wrote as the `bad` example and the corrected line as the `good` example,
write a `message` that says what to do instead, then run `not-twice test`.
```

From then on a correction costs you one sentence, once.

## What it does not do

- **It matches one line at a time.** A rule cannot see the line above. For anything structural, use a
  real linter and keep `not-twice` for the project-specific rules a linter does not have.
- **Moved code counts as added.** If you move or reformat old lines, they are new lines in the diff.
  Fix them or ignore them explicitly.
- **It needs git history.** A shallow clone has no merge base. The tool then compares against the
  base ref directly and says so.

## Reference

```text
not-twice [--base <ref>] [--config <file>] [--hook]
not-twice test [--config <file>]
```

`--base` defaults to `origin/HEAD`, then `origin/main`, `origin/master`, then `HEAD`. The comparison is
against the merge base, and covers committed, staged, unstaged and untracked lines.

Exit status: 0 clean, 1 violations (2 with `--hook`), 3 bad usage or broken rules.

## License

MIT

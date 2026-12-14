// Each test builds a throwaway git repository and runs the CLI against it.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'not-twice.mjs')
const RULES = `export default [
  { id: 'no-debugger', files: /\\.js$/, match: /\\bdebugger\\b/, message: 'Remove the debugger statement.',
    bad: ['  debugger'], good: ['// a debugging note'] },
]
`

// repo({ 'a.js': 'text' }) -> a repository with those files committed on main
function repo(files, rules = RULES) {
  const dir = mkdtempSync(join(tmpdir(), 'not-twice-'))
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' })
  const write = (name, text) => { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), text) }
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'test'); git('config', 'core.autocrlf', 'false')
  write('not-twice.config.mjs', rules)
  for (const [name, text] of Object.entries(files)) write(name, text)
  git('add', '-A'); git('commit', '-q', '-m', 'base')
  const run = (args = [], input) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8', input, env: { ...process.env, GITHUB_ACTIONS: '' } })
  return { dir, git, write, run, done: () => rmSync(dir, { recursive: true, force: true }) }
}

test('a line that was already there is left alone, a new one is caught', () => {
  const r = repo({ 'old.js': 'let a = 1\ndebugger\nlet b = 2\n' })
  r.write('old.js', 'let a = 1\ndebugger\nlet b = 2\ndebugger // new\n')
  const out = r.run()
  assert.equal(out.status, 1)
  assert.match(out.stdout, /old\.js:4 {2}no-debugger/)
  assert.doesNotMatch(out.stdout, /old\.js:2/)   // the reason this tool exists: legacy lines do not block you
  assert.match(out.stdout, /Remove the debugger statement/)
  r.done()
})

test('clean when nothing added breaks a rule', () => {
  const r = repo({ 'old.js': 'debugger\n' })
  r.write('old.js', 'debugger\nlet ok = 1\n')
  const out = r.run()
  assert.equal(out.status, 0)
  assert.match(out.stdout, /1 added lines .* clean/)
  r.done()
})

test('new untracked files are checked, files outside the rule are not', () => {
  const r = repo({})
  r.write('src/new.js', 'debugger\n')
  r.write('notes.md', 'how to use the debugger\n')
  const out = r.run()
  assert.equal(out.status, 1)
  assert.match(out.stdout, /src\/new\.js:1/)
  assert.doesNotMatch(out.stdout, /notes\.md/)
  r.done()
})

test('lines committed on a branch are checked against the merge base', () => {
  const r = repo({ 'a.js': 'let a\n' })
  r.git('checkout', '-q', '-b', 'feature')
  r.write('a.js', 'let a\ndebugger\n'); r.git('commit', '-qam', 'work')
  r.git('checkout', '-q', 'main'); r.write('b.js', 'debugger\n'); r.git('add', '-A'); r.git('commit', '-qm', 'someone else')
  r.git('checkout', '-q', 'feature')
  const out = r.run(['--base', 'main'])
  assert.equal(out.status, 1)
  assert.match(out.stdout, /a\.js:2/)
  assert.doesNotMatch(out.stdout, /b\.js/)   // added on main after the fork, not by this branch
  r.done()
})

test('not-twice-ignore with the rule id lets one line through', () => {
  const r = repo({})
  r.write('a.js', 'debugger // not-twice-ignore no-debugger repro for a browser bug\ndebugger // not-twice-ignore other-rule\n')
  const out = r.run()
  assert.match(out.stdout, /a\.js:2/)
  assert.doesNotMatch(out.stdout, /a\.js:1/)
  r.done()
})

test('the rules file may quote its own bad examples', () => {
  const r = repo({})
  r.write('not-twice.config.mjs', RULES.replace("id: 'no-debugger', files: /\\.js$/,", "id: 'no-debugger',") + '// edited\n')
  assert.equal(r.run().status, 0)
  r.done()
})

test('a rule that does not catch its own bad example is refused', () => {
  const r = repo({}, RULES.replace("bad: ['  debugger']", "bad: ['console.log(1)']"))
  for (const args of [[], ['test']]) {
    const out = r.run(args)
    assert.equal(out.status, 3)
    assert.match(out.stderr, /no-debugger: bad example is not caught: console\.log\(1\)/)
  }
  r.done()
})

test('a rule that catches its own good example is refused', () => {
  const r = repo({}, RULES.replace("good: ['// a debugging note']", "good: ['debugger']"))
  const out = r.run(['test'])
  assert.equal(out.status, 3)
  assert.match(out.stderr, /good example is caught/)
  r.done()
})

test('test command passes for sound rules', () => {
  const r = repo({})
  const out = r.run(['test'])
  assert.equal(out.status, 0)
  assert.match(out.stdout, /1 rules match their examples/)
  r.done()
})

test('--hook is silent when clean, and blocks with exit 2 on stderr when not', () => {
  const r = repo({})
  let out = r.run(['--hook'], '{"stop_hook_active":false}')
  assert.deepEqual([out.status, out.stdout, out.stderr], [0, '', ''])
  r.write('a.js', 'debugger\n')
  out = r.run(['--hook'], '{"stop_hook_active":false}')
  assert.equal(out.status, 2)
  assert.equal(out.stdout, '')   // Codex treats plain text on stdout from a Stop hook as invalid
  assert.match(out.stderr, /a\.js:1 {2}no-debugger/)
  r.done()
})

test('--hook does not block a second time in the same turn', () => {
  const r = repo({})
  r.write('a.js', 'debugger\n')
  const out = r.run(['--hook'], '{"stop_hook_active":true}')
  assert.equal(out.status, 0)
  assert.match(out.stderr, /no-debugger/)
  r.done()
})

test('GitHub Actions gets one annotation per violation', () => {
  const r = repo({})
  r.write('a.js', 'debugger\n')
  const out = spawnSync(process.execPath, [CLI], { cwd: r.dir, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'true' } })
  assert.match(out.stdout, /^::error file=a\.js,line=1,title=no-debugger::Remove the debugger statement\.$/m)
  r.done()
})

test('deleted and renamed files do not confuse the line numbers', () => {
  const r = repo({ 'gone.js': 'debugger\n', 'moved.js': 'let a\nlet b\n' })
  r.git('rm', '-q', 'gone.js'); r.git('mv', 'moved.js', 'renamed.js')
  r.write('renamed.js', 'let a\nlet b\ndebugger\n')
  const out = r.run()
  assert.equal(out.status, 1)
  assert.match(out.stdout, /renamed\.js:3/)
  assert.doesNotMatch(out.stdout, /gone\.js/)
  r.done()
})

test('the test command needs no git repository', () => {
  const dir = mkdtempSync(join(tmpdir(), 'not-twice-plain-'))
  writeFileSync(join(dir, 'not-twice.config.mjs'), RULES)
  const out = spawnSync(process.execPath, [CLI, 'test'], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(dir) } })
  assert.equal(out.status, 0, out.stderr)
  rmSync(dir, { recursive: true, force: true })
})

// the README's example rules are real: they have to pass their own examples
test('the rules shown in the README are sound', () => {
  const readme = readFileSync(join(dirname(CLI), 'README.md'), 'utf8')
  const quick = /```js\n(export default \[[\s\S]*?\n\])\n```/.exec(readme)[1]
  const more = /```js\n(\/\/ layering[\s\S]*?)\n```/.exec(readme)[1]
  const dir = mkdtempSync(join(tmpdir(), 'not-twice-readme-'))
  writeFileSync(join(dir, 'not-twice.config.mjs'), quick.replace(/\n\]$/, '\n' + more + '\n]'))
  const out = spawnSync(process.execPath, [CLI, 'test'], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(dir) } })
  assert.equal(out.status, 0, out.stderr)
  assert.match(out.stdout, /4 rules match their examples/)
  rmSync(dir, { recursive: true, force: true })
})

#!/usr/bin/env node
// not-twice: turn a correction into a check that only bites lines you add. See README.md.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const USAGE = `not-twice [--base <ref>] [--config <file>] [--hook]   check the lines added since <ref>
not-twice test [--config <file>]                      check that every rule matches its own examples

  --base <ref>    compare against the merge base with <ref>
                  (default: origin/HEAD, origin/main or origin/master, else HEAD)
  --config <file> rules file (default: not-twice.config.mjs at the repository root)
  --hook          run as a coding-agent Stop hook: silent when clean, exit 2 with the
                  violations on stderr so the agent fixes them before it stops

Exit status: 0 clean, 1 violations (2 with --hook), 3 bad usage or broken rules.`

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const fail = (msg) => { console.error(`not-twice: ${msg}`); process.exit(3) }
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] })
const tryGit = (cwd, ...args) => { try { return git(cwd, ...args).trim() } catch { return '' } }

// Every rule proves itself before it is used: each `bad` line must match, each `good` line must not.
async function loadRules(file) {
  if (!existsSync(file)) fail(`no rules file at ${file} (see README: "Write a rule")`)
  const rules = (await import(pathToFileURL(file).href)).default
  if (!Array.isArray(rules)) fail(`${file} must "export default" an array of rules`)
  const errors = [], seen = new Set()
  for (const [i, r] of rules.entries()) {
    const at = `rule ${r?.id ?? `#${i + 1}`}`
    if (typeof r?.id !== 'string' || !r.id) { errors.push(`${at}: needs an id`); continue }
    if (seen.has(r.id)) errors.push(`${at}: duplicate id`)
    seen.add(r.id)
    if (!(r.match instanceof RegExp)) { errors.push(`${at}: match must be a RegExp`); continue }
    if (r.files !== undefined && !(r.files instanceof RegExp)) errors.push(`${at}: files must be a RegExp`)
    if (typeof r.message !== 'string' || !r.message) errors.push(`${at}: needs a message that says what to do instead`)
    if (!Array.isArray(r.bad) || !r.bad.length) errors.push(`${at}: needs at least one bad example`)
    // drop g and y: they make RegExp.test() remember where it stopped
    r.match = new RegExp(r.match.source, r.match.flags.replace(/[gy]/g, ''))
    for (const line of r.bad ?? []) if (!r.match.test(line)) errors.push(`${at}: bad example is not caught: ${line}`)
    for (const line of r.good ?? []) if (r.match.test(line)) errors.push(`${at}: good example is caught: ${line}`)
  }
  if (errors.length) fail(`broken rules in ${file}\n  ${errors.join('\n  ')}`)
  return rules
}

function resolveBase(root, base) {
  if (base && /^0+$/.test(base)) base = undefined   // GitHub's "before" sha on a new branch
  base ??= ['origin/HEAD', 'origin/main', 'origin/master', 'HEAD'].find((ref) => tryGit(root, 'rev-parse', '--verify', '-q', `${ref}^{commit}`))
  if (!base) return { base: EMPTY_TREE, label: 'the empty tree (no commits yet)' }
  if (!tryGit(root, 'rev-parse', '--verify', '-q', `${base}^{commit}`)) fail(`unknown ref ${base}`)
  // the merge base, so lines that only changed on the other branch are not counted as added here
  const fork = tryGit(root, 'merge-base', base, 'HEAD')
  if (!fork) console.error(`not-twice: no merge base with ${base} (shallow clone?), comparing against it directly`)
  return { base: fork || base, label: base }
}

// Lines added since `base`, in the working tree: committed, staged, unstaged and untracked.
function addedLines(root, base) {
  const lines = []
  const diff = git(root, '-c', 'core.quotePath=false', 'diff', '-U0', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', base, '--')
  let file = null, n = 0, header = false
  for (const raw of diff.split('\n')) {
    const l = raw.replace(/\r$/, '')
    if (l.startsWith('diff --git ')) { header = true; file = null; continue }
    if (header && l.startsWith('+++ ')) { file = l === '+++ /dev/null' ? null : l.slice(6).replace(/\t$/, ''); continue }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l)
    if (hunk) { header = false; n = +hunk[1]; continue }
    if (!header && file && l.startsWith('+')) lines.push({ file, line: n++, text: l.slice(1) })
  }
  for (const f of git(root, 'ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean)) {
    const buf = readFileSync(join(root, f))
    if (buf.includes(0)) continue   // binary
    buf.toString('utf8').split('\n').forEach((text, i) => lines.push({ file: f, line: i + 1, text: text.replace(/\r$/, '') }))
  }
  return lines
}

function check(lines, rules, skipFile) {
  const hits = []
  for (const l of lines) {
    if (l.file === skipFile) continue   // the rules file quotes its own bad examples
    for (const r of rules) {
      if (r.files && !r.files.test(l.file)) continue
      if (!r.match.test(l.text)) continue
      if (l.text.includes('not-twice-ignore') && l.text.includes(r.id)) continue
      hits.push({ ...l, rule: r })
    }
  }
  return hits
}

async function main() {
  let args
  try {
    args = parseArgs({ allowPositionals: true, options: { base: { type: 'string' }, config: { type: 'string' }, hook: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } })
  } catch (e) { fail(`${e.message}\n\n${USAGE}`) }
  const { values: opt, positionals } = args
  if (opt.help) { console.log(USAGE); return 0 }
  if (positionals.length > 1 || (positionals[0] && positionals[0] !== 'test')) fail(`unknown command ${positionals.join(' ')}\n\n${USAGE}`)

  const root = tryGit(process.cwd(), 'rev-parse', '--show-toplevel')
  const configFile = resolve(opt.config ?? join(root || process.cwd(), 'not-twice.config.mjs'))
  const rules = await loadRules(configFile)
  if (positionals[0] === 'test') { console.log(`not-twice: ${rules.length} rules match their examples`); return 0 }

  if (!root) fail('not inside a git repository')
  const { base, label } = resolveBase(root, opt.base)
  const lines = addedLines(root, base)
  const skip = relative(resolve(root), configFile).split(sep).join('/')
  const hits = check(lines, rules, skip)

  if (opt.hook) {
    if (!hits.length) return 0   // a Stop hook that exits 0 must stay silent
    // the agent already got one chance in this turn: report, but let it stop instead of looping
    let again = false
    try { again = !process.stdin.isTTY && JSON.parse(readFileSync(0, 'utf8')).stop_hook_active === true } catch {}
    console.error(report(hits) + '\n\nFix these lines before you finish. If a rule is wrong for a line, end that line with a comment: not-twice-ignore <rule id> <reason>.')
    return again ? 0 : 2
  }
  if (!hits.length) { console.log(`not-twice: ${lines.length} added lines since ${label}, ${rules.length} rules, clean`); return 0 }
  if (process.env.GITHUB_ACTIONS) for (const h of hits) console.log(`::error file=${h.file},line=${h.line},title=${h.rule.id}::${h.rule.message.replace(/\r?\n/g, ' ')}`)
  console.log(report(hits) + `\n\nnot-twice: ${hits.length} violation${hits.length === 1 ? '' : 's'} in the lines added since ${label}`)
  return 1
}

const report = (hits) => hits.map((h) => `${h.file}:${h.line}  ${h.rule.id}\n  ${h.text.trim().slice(0, 200)}\n  -> ${h.rule.message}`).join('\n')

process.exitCode = await main()

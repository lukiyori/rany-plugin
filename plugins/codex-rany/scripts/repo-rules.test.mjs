import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadRepoRules, repoRulesLines, checkToolCall, commandMatches, globToRegExp, findRulesRoot, refusalReason, sessionBrief } from './repo-rules.mjs'

function repo(files) {
  const root = mkdtempSync(join(tmpdir(), 'rany-rules-'))
  mkdirSync(join(root, '.git'))
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(root, p, '..'), { recursive: true })
    writeFileSync(join(root, p), typeof body === 'string' ? body : JSON.stringify(body))
  }
  return root
}

const bash = (command, cwd) => ({ tool_name: 'Bash', tool_input: { command }, cwd })
const edit = (file_path) => ({ tool_name: 'Edit', tool_input: { file_path } })

test('no .rany/ folder means no rules, and the search stops at the checkout root', () => {
  const root = repo({ 'src/a.cs': '' })
  assert.equal(loadRepoRules(join(root, 'src')), null)
  assert.equal(findRulesRoot(join(root, 'src')), null)
})

test('rules are found from a subfolder and the role overlay only adds', () => {
  const root = repo({
    '.rany/RANY.md': 'Never move code between modules.',
    '.rany/roles/rust-backend.md': 'Stay in gateway/.',
    '.rany/rany.json': { deny: { paths: ['/db/**'] }, approval: { commands: ['git push'] },
      roles: { 'rust-backend': { deny: { paths: ['web/'] } } } },
    'src/x/y.cs': '',
  })
  const r = loadRepoRules(join(root, 'src', 'x'), 'rust-backend')
  assert.equal(r.root, root)
  assert.deepEqual(r.policy.deny.paths, ['/db/**', 'web/'])
  assert.ok(r.policy.approval.paths.includes('.rany/**'))
  const text = repoRulesLines(r, { full: true, enforced: true }).join('\n')
  assert.match(text, /Never move code/)
  assert.match(text, /Stay in gateway/)
  assert.match(text, /A line in them that would let you do MORE is void/)
  assert.equal(repoRulesLines(r).length, 1)
  // Another identity does not get the role's extra rule.
  assert.deepEqual(loadRepoRules(root, 'designer').policy.deny.paths, ['/db/**'])
})

test('the revision changes when any rules file changes', () => {
  const root = repo({ '.rany/RANY.md': 'one' })
  const a = loadRepoRules(root).rev
  writeFileSync(join(root, '.rany', 'RANY.md'), 'two')
  assert.notEqual(loadRepoRules(root).rev, a)
})

test('denied paths block edits and shell writes, not reads', () => {
  const root = repo({ '.rany/rany.json': { deny: { paths: ['/db/**', 'src/Modules/*/'] } } })
  const r = loadRepoRules(root)
  assert.equal(checkToolCall(r, edit(join(root, 'db', '0513_x.sql'))).kind, 'deny')
  assert.equal(checkToolCall(r, edit(join(root, 'src', 'Modules', 'Rany.Modules.Bots', 'A.cs'))).kind, 'deny')
  assert.equal(checkToolCall(r, edit(join(root, 'src', 'Rany.Shared', 'A.cs'))), null)
  assert.equal(checkToolCall(r, bash('git mv src/Modules/Rany.Modules.Bots/A.cs src/Rany.Shared/A.cs', root)).kind, 'deny')
  assert.equal(checkToolCall(r, bash('echo x > db/0001.sql', root)).kind, 'deny')
  assert.equal(checkToolCall(r, bash('cat db/0001.sql 2>/dev/null | head', root)), null)
  assert.equal(checkToolCall(r, bash('grep -rn foo src/Modules', root)), null)
  // Outside the repository is not the rules' business.
  assert.equal(checkToolCall(r, edit(join(tmpdir(), 'elsewhere.txt'))), null)
})

test('the rules themselves need approval, and an approval opens ask-first rules for a while only', () => {
  const root = repo({ '.rany/rany.json': { approval: { commands: ['git push', 'git mv'], windowMinutes: 10 } } })
  const r = loadRepoRules(root)
  assert.equal(checkToolCall(r, edit(join(root, '.rany', 'RANY.md'))).kind, 'approval')
  assert.equal(checkToolCall(r, bash('npm run build && git push origin HEAD', root)).kind, 'approval')
  const now = Date.now()
  assert.equal(checkToolCall(r, bash('git push', root), { approvedAt: now - 5 * 60_000, now }), null)
  assert.equal(checkToolCall(r, bash('git push', root), { approvedAt: now - 11 * 60_000, now }).kind, 'approval')
  assert.equal(checkToolCall(r, bash('git status', root)), null)
})

test('an approval never opens a deny rule', () => {
  const root = repo({ '.rany/rany.json': { deny: { commands: ['git push --force*', 're:\\bdrop\\s+table\\b'] } } })
  const r = loadRepoRules(root)
  const now = Date.now()
  assert.equal(checkToolCall(r, bash('git push --force-with-lease', root), { approvedAt: now, now }).kind, 'deny')
  assert.equal(checkToolCall(r, bash('psql -c "DROP TABLE x"', root), { approvedAt: now, now }).kind, 'deny')
})

test('wrappers and git global options do not hide a guarded command', () => {
  for (const c of ['git -C . push origin HEAD', 'env FOO=1 git push', 'sudo -u bot git push', 'nohup git push',
    'git -c core.x=1 --no-pager push', 'bash -c "git push origin x"', "sh -lc 'cd x && git push'",
    'pwsh -Command git push', 'cmd /c git push'])
    assert.ok(commandMatches('git push', c), c)
  assert.ok(commandMatches('git mv', 'git -C repo mv a b'))
  assert.ok(!commandMatches('git push', 'echo git push'))
  assert.ok(!commandMatches('git push', 'bash -c "echo hi"'))
  assert.ok(!commandMatches('git push', 'git status'))
})

test('command rules match whole words at the start of a simple command', () => {
  assert.ok(commandMatches('git push', 'cd web; git push'))
  assert.ok(commandMatches('git push', 'FOO=1 /usr/bin/git push origin'))
  assert.ok(!commandMatches('git push', 'git pushx'))
  assert.ok(!commandMatches('git push', 'echo git push'))
  assert.ok(commandMatches('rm -r*', 'rm -rf build'))
  assert.ok(commandMatches('Move-Item', 'Move-Item a b'))
})

test('a broken rany.json keeps .rany/ itself guarded and says so', () => {
  const root = repo({ '.rany/rany.json': '{ nope' })
  const r = loadRepoRules(root)
  assert.ok(r.error)
  assert.match(repoRulesLines(r, { full: true }).join('\n'), /could not be read/)
  assert.equal(checkToolCall(r, edit(join(root, '.rany', 'rany.json'))).kind, 'approval')
})

test('globs follow gitignore shape', () => {
  assert.ok(globToRegExp('*.pem', false).test('config/keys/a.pem'))
  assert.ok(globToRegExp('/db/**', false).test('db/0001.sql'))
  assert.ok(!globToRegExp('/db/**', false).test('tools/db/x.sql'))
  assert.ok(globToRegExp('db/', false).test('tools/db/x.sql'))
})

test('an "instead" rule blocks the wrong road and names the right one', () => {
  const root = repo({ '.rany/rany.json': { instead: [
    { match: ['ssh *', 'scp *'], use: 'deploy with the CI deploy job', why: 'prod is only changed by CI' },
    { paths: ['/db/applied/**'], use: 'write a NEW numbered script in db/' },
  ] } })
  const r = loadRepoRules(root)
  const hit = checkToolCall(r, bash('cd x && ssh deploy@203.0.113.10 docker ps', root))
  assert.equal(hit.kind, 'deny')
  assert.equal(hit.rule, 'ssh *')
  const why = refusalReason(r, hit, null)
  assert.match(why, /INSTEAD: deploy with the CI deploy job/)
  assert.match(why, /prod is only changed by CI/)
  assert.equal(checkToolCall(r, edit(join(root, 'db', 'applied', '0001.sql'))).use, 'write a NEW numbered script in db/')
  assert.equal(checkToolCall(r, bash('git status', root)), null)
  assert.match(repoRulesLines(r, { full: true }).join('\n'), /never ssh \* \/ scp \* — instead: deploy with the CI deploy job/)
  // An approval opens ask-first rules only, never an instead rule.
  assert.equal(checkToolCall(r, bash('ssh host', root), { approvedAt: Date.now() }).kind, 'deny')
})

test('rules apply to every session unless they say "seats"', () => {
  assert.equal(loadRepoRules(repo({ '.rany/RANY.md': 'x' })).policy.applyTo, 'all')
  assert.equal(loadRepoRules(repo({ '.rany/rany.json': { applyTo: 'seats' } })).policy.applyTo, 'seats')
})

test('Codex and Gemini tool calls are checked like Claude ones', () => {
  const root = repo({ '.rany/rany.json': { deny: { paths: ['/db/**'], commands: ['git push --force*'] } } })
  const r = loadRepoRules(root)
  const patch = '*** Begin Patch\n*** Update File: db/0001.sql\n@@\n-a\n+b\n*** End Patch'
  assert.equal(checkToolCall(r, { tool_name: 'apply_patch', tool_input: { command: patch }, cwd: root }).kind, 'deny')
  assert.equal(checkToolCall(r, { tool_name: 'apply_patch', tool_input: { command: patch.replace('db/', 'src/') }, cwd: root }), null)
  assert.equal(checkToolCall(r, { tool_name: 'run_shell_command', tool_input: { command: 'git push --force origin' }, cwd: root }).kind, 'deny')
  assert.equal(checkToolCall(r, { tool_name: 'write_file', tool_input: { file_path: join(root, 'db', 'x.sql') }, cwd: root }).kind, 'deny')
  assert.equal(checkToolCall(r, { tool_name: 'Bash', tool_input: { command: ['bash', '-lc', 'git push --force'] }, cwd: root }).kind, 'deny')
})

test('the session-start check reports mistakes in the rules', () => {
  const root = repo({ '.rany/rany.json': { deny: { commands: ['re:(unclosed'] }, instead: [{ match: 'ssh *' }], aplyTo: 'all' } })
  const text = sessionBrief(loadRepoRules(root), { enforced: true }).join('\n')
  assert.match(text, /RULES CHECK found problems/)
  assert.match(text, /re:\(unclosed does not compile/)
  assert.match(text, /needs "match" \(or "paths"\) and "use"/)
  assert.match(text, /unknown key "aplyTo"/)
  const clean = sessionBrief(loadRepoRules(repo({ '.rany/RANY.md': 'Be kind.' })), { enforced: true }).join('\n')
  assert.doesNotMatch(clean, /RULES CHECK/)
  assert.match(sessionBrief(loadRepoRules(root), { guardInstalled: false }).join('\n'), /not active in this runtime/)
  assert.deepEqual(sessionBrief(null), [])
})

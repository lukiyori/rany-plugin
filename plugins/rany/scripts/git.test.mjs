// node --test plugins/rany/scripts/git.test.mjs
//
// The real script and the real `git`, against a stand-in for RANY, with a home folder and Git config of their own.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('./git.mjs', import.meta.url))
const ORIGIN = 'https://git.example.com'
const home = mkdtempSync(join(tmpdir(), 'rany-git-'))
const gitconfig = join(home, 'gitconfig')
let server, api, repos = [], mayAsk = false, asked = [], answers = {}
let refused = false

before(async () => {
  server = createServer((req, res) => {
    let text = ''
    req.on('data', (c) => { text += c }).on('end', () => {
      asked.push([req.headers.authorization, req.url, text && JSON.parse(text)])
      const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
      if (req.url === '/git/agent') return send(200, { origin: ORIGIN, email: '7@users.noreply.rany.work', mayAsk, repos })
      if (req.url === '/mcp') return send(200, { result: { isError: refused, content: [{ text: refused ? '{"error":"not_found"}' : '{"requestId":"9"}' }] } })
      return JSON.parse(text).path === 'acme/app.git'
        ? send(200, { origin: ORIGIN, username: 'rainman-ai', password: 'short-lived', expiresAt: '1900000000' }) : answers[JSON.parse(text).path]?.length > 1 ? send(...answers[JSON.parse(text).path].shift())
          : send(...(answers[JSON.parse(text).path]?.[0] ?? [403, { error: 'not_allowed' }]))
    })
  }).listen(0, '127.0.0.1')
  await new Promise((r) => server.once('listening', r))
  api = `http://127.0.0.1:${server.address().port}`
  // What a person had before: a helper that answers with their own account.
  writeFileSync(join(home, 'theirs.mjs'), "if (process.argv[2] === 'get') console.log('username=person\\npassword=their-own')")
  writeFileSync(gitconfig, `[credential]\n\thelper = "!node '${join(home, 'theirs.mjs').replaceAll('\\', '/')}'"\n`)
})
after(() => { server.close(); rmSync(home, { recursive: true, force: true }) })

function run(cmd, args, { input = '', agent = true, cwd } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|CODEX|RANY_|GIT_)/i.test(k)))
  const p = spawn(cmd, args, { cwd, env: { ...env, HOME: home, USERPROFILE: home, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0', RANY_API_URL: api, RANY_PERSONA_TOKEN: 'rany_persona_t', RANY_GIT_WAIT: '1', ...(agent ? { CLAUDECODE: '1' } : {}) } })
  const out = { stdout: '', stderr: '' }
  p.stdout.on('data', (d) => { out.stdout += d }); p.stderr.on('data', (d) => { out.stderr += d }); p.stdin.end(input)
  return new Promise((resolve) => p.on('close', (code) => resolve({ code, ...out })))
}
const fill = (path, agent) => run('git', ['credential', 'fill'], { input: `protocol=https\nhost=git.example.com\npath=${path}\n\n`, agent })

test('an AI that was let into nothing changes nothing and says nothing', async () => {
  const was = readFileSync(gitconfig, 'utf8')
  assert.deepEqual(await run('node', [SCRIPT, 'setup']), { code: 0, stdout: '', stderr: '' })
  assert.equal(readFileSync(gitconfig, 'utf8'), was)
})

test('a session start teaches Git once and tells the AI what it may use', async () => {
  repos = [{ name: 'acme/app', cloneUrl: `${ORIGIN}/acme/app.git`, level: 'write' }]
  const said = JSON.parse((await run('node', [SCRIPT, 'setup'])).stdout).hookSpecificOutput.additionalContext
  assert.match(said, /acme\/app\.git \(read and write\)/)
  const first = readFileSync(gitconfig, 'utf8')
  await run('node', [SCRIPT, 'setup'])
  assert.equal(readFileSync(gitconfig, 'utf8'), first)
  assert.doesNotMatch(first + said, /rany_persona|short-lived/)
})

test('Git gets the AI its own access, for the repository it asked for', async () => {
  asked = []
  const r = await fill('acme/app.git')
  assert.match(r.stdout, /username=rainman-ai\r?\npassword=short-lived/)
  assert.deepEqual(asked, [['Bot rany_persona_t', '/git/agent/credential', { path: 'acme/app.git' }]])
})

test('a refusal is said in words and nobody is asked for a password', async () => {
  const r = await fill('acme/secret.git')
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /cannot use that repository/)
  assert.doesNotMatch(r.stdout, /person|their-own/)
})

test('a repository somebody has to approve: waits for the answer, then says what to do', async () => {
  const waiting = [403, { error: 'waiting' }]
  answers['acme/new.git'] = [waiting, [200, { origin: ORIGIN, username: 'rainman-ai', password: 'approved', expiresAt: '1900000000' }]]
  assert.match((await fill('acme/new.git')).stdout, /password=approved/)
  answers['acme/new.git'] = [waiting]
  assert.match((await fill('acme/new.git')).stderr, /run the same command again once it is approved/)
  answers['acme/new.git'] = [[403, { error: 'refused' }]]
  assert.match((await fill('acme/new.git')).stderr, /Do not keep trying/)
})

test('an AI that may only ask is told so', async () => {
  const was = repos
  repos = []; mayAsk = true
  assert.match((await run('node', [SCRIPT, 'setup'])).stdout, /not let into a repository yet.*RANY asks a person/)
  repos = was; mayAsk = false
})

test('a person keeps their own account', async () => {
  asked = []
  const r = await fill('acme/app.git', false)
  assert.match(r.stdout, /username=person\r?\npassword=their-own/)
  assert.deepEqual(asked, [])
})

test('a session without the merge tool asks with the same words', async () => {
  const dir = join(home, 'checkout')
  await run('git', ['init', '-q', dir])
  await run('git', ['-C', dir, 'remote', 'add', 'origin', `${ORIGIN}/acme/app.git`])
  const merge = (...args) => run('node', [SCRIPT, ...args], { cwd: dir })
  asked = []
  const r = await merge('merge', '7', '11', '22')
  assert.equal(r.code, 0)
  assert.match(r.stdout, /"requestId":"9"/)
  assert.deepEqual(asked[0][2].params, { name: 'merge_pull_request', arguments: { channelId: '11', agentId: '22', repository: 'acme/app', number: 7 } })
  refused = true
  const no = await merge('merge', '7', '11', '22')
  assert.deepEqual([no.code, no.stdout], [1, 'Not asked: {"error":"not_found"}\n'])
  assert.equal((await merge('merge', 'x')).code, 1)
})

test("somebody's own setting for the address is left alone", async () => {
  const was = readFileSync(gitconfig, 'utf8')
  writeFileSync(gitconfig, `[credential "${ORIGIN}"]\n\thelper = store\n`)
  assert.match((await run('node', [SCRIPT, 'setup'])).stdout, /its own credential helper/)
  assert.equal(readFileSync(gitconfig, 'utf8'), `[credential "${ORIGIN}"]\n\thelper = store\n`)
  writeFileSync(gitconfig, was)
})

test('both plugins carry the same file', { skip: !SCRIPT.replaceAll('\\', '/').includes('plugins/rany/') }, () => {
  assert.equal(readFileSync(SCRIPT, 'utf8'), readFileSync(new URL('../../codex-rany/scripts/git.mjs', import.meta.url), 'utf8'))
})

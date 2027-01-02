// node --test plugins/codex-rany/scripts/codex-process.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { codexAncestor, listProcesses, sessionOpen } from './codex-process.mjs'

const STALE = 20 * 60_000
const now = 10 * STALE
const at = { now, bootedAt: 0 }

test('a terminal idle past the limit is open while its Codex process runs, and closed once it is gone', () => {
  assert.equal(sessionOpen({ ts: now - 2 * STALE, pid: 7 }, STALE, { ...at, alive: () => true }), true)
  assert.equal(sessionOpen({ ts: now - 2 * STALE, pid: 7 }, STALE, { ...at, alive: () => false }), false)
  assert.equal(sessionOpen({ ts: now - 2 * STALE }, STALE, { ...at, alive: () => true }), false, 'no known process: the heartbeat decides')
  assert.equal(sessionOpen({ ts: now - 1 }, STALE, { ...at, alive: () => false }), true, 'a fresh heartbeat is enough')
  assert.equal(sessionOpen({ ts: now - 2 * STALE, pid: 7 }, STALE, { now, bootedAt: now - STALE, alive: () => true }), false, 'a process number from before the last boot')
})

test('the terminal is the outermost Codex process above the hook', () => {
  const procs = new Map([[1, { ppid: 0, name: 'explorer.exe' }], [2, { ppid: 1, name: 'node.exe' }], [3, { ppid: 2, name: 'codex.exe' }],
    [4, { ppid: 3, name: 'codex.exe' }], [5, { ppid: 4, name: 'cmd.exe' }], [6, { ppid: 1, name: 'node.exe' }]])
  assert.equal(codexAncestor(procs, 5), 3)
  assert.equal(codexAncestor(procs, 6), null)
  assert.equal(codexAncestor(new Map([[8, { ppid: 8, name: 'x' }]]), 8), null, 'a loop ends')
  assert.equal(codexAncestor(new Map([[9, { ppid: 0, name: '/usr/local/bin/codex' }]]), 9), 9)
})

test('this machine can list its processes', () => assert.ok(listProcesses().has(process.pid)))

test('the bridge keeps the row of an idle open terminal and drops the one of a closed terminal', () => {
  const home = mkdtempSync(join(tmpdir(), 'rany-codex-process-'))
  const dir = join(home, '.rany-plugin', 'codex-sessions')
  mkdirSync(dir, { recursive: true })
  const closed = spawnSync(process.execPath, ['-e', '']).pid
  const write = (name, pid) => writeFileSync(join(dir, `${name}.json`), JSON.stringify({ dir: home, threadId: name, pid, ts: Date.now() - 2 * STALE }))
  write('open', process.pid)
  write('closed', closed)
  spawnSync(process.execPath, [fileURLToPath(new URL('./bridge.mjs', import.meta.url)), '--status'],
    { cwd: home, env: { ...process.env, HOME: home, USERPROFILE: home, RANY_PERSONA_TOKEN: '' }, timeout: 20000 })
  assert.deepEqual(readdirSync(dir), ['open.json'])
  assert.equal(JSON.parse(readFileSync(join(dir, 'open.json'), 'utf8')).pid, process.pid)
})

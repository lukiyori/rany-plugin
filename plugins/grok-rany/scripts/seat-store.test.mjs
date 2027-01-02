// node --test plugins/<plugin>/scripts/seat-store.test.mjs — byte-identical in gemini-rany, grok-rany, kimi-rany and
// zcode-rany. Unit cases for seat-store.mjs, then the plugin's REAL bridge (daemon and CLI) against a fake gateway:
// which session a room message goes to when seats of several runtimes share a machine (plugin audit, 2027-01-02).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trackedLoad, trackedSave, applyChange, heldByOtherAgent, resumedBy, mateLive, leadOf } from './seat-store.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const AGENT = basename(dirname(HERE)).replace(/-rany$/, '')       // gemini | grok | kimi | zcode
const FIELD = `${AGENT}SessionId`
const bridge = join(HERE, 'bridge.mjs')
const tmp = () => mkdtempSync(join(tmpdir(), `rany-${AGENT}-store-`))

describe(`${AGENT}: the shared modules are the same in every plugin that carries them`, () => {
  for (const f of ['seat-store.mjs', 'json-store.mjs', 'seat-store.test.mjs']) {
    for (const p of ['gemini', 'grok', 'kimi', 'zcode']) {
      const other = join(HERE, '..', '..', `${p}-rany`, 'scripts', f)
      if (p === AGENT || !existsSync(other)) continue
      it(`${f} matches ${p}-rany`, () => assert.equal(readFileSync(join(HERE, f), 'utf8').replace(/\r\n/g, '\n'), readFileSync(other, 'utf8').replace(/\r\n/g, '\n')))
    }
  }
  it('json-store.mjs matches the Claude plugin\'s', () => {
    const claude = join(HERE, '..', '..', 'rany', 'scripts', 'json-store.mjs')
    if (existsSync(claude)) assert.equal(readFileSync(join(HERE, 'json-store.mjs'), 'utf8').replace(/\r\n/g, '\n'), readFileSync(claude, 'utf8').replace(/\r\n/g, '\n'))
  })
})

describe('trackedSave: only this caller\'s changes, onto the file as it is now', () => {
  const file = (d) => join(d, 'bindings.json')
  it('a key another window added after my load survives my save', () => {
    const d = tmp()
    try {
      writeFileSync(file(d), JSON.stringify({ boards: { a: 1 } }))
      const mine = trackedLoad(file(d), 'boards')
      writeFileSync(file(d), JSON.stringify({ boards: { a: 1, theirs: 2 } })) // another window, meanwhile
      mine.mine = 3
      trackedSave(file(d), 'boards', mine)
      assert.deepEqual(JSON.parse(readFileSync(file(d), 'utf8')).boards, { a: 1, theirs: 2, mine: 3 })
    } finally { rmSync(d, { recursive: true, force: true }) }
  })
  it('a key another window deleted meanwhile is not put back', () => {
    const d = tmp()
    try {
      writeFileSync(file(d), JSON.stringify({ boards: { a: 1, gone: 2 } }))
      const mine = trackedLoad(file(d), 'boards')
      writeFileSync(file(d), JSON.stringify({ boards: { a: 1 } }))
      mine.x = 1
      trackedSave(file(d), 'boards', mine)
      assert.deepEqual(JSON.parse(readFileSync(file(d), 'utf8')).boards, { a: 1, x: 1 })
    } finally { rmSync(d, { recursive: true, force: true }) }
  })
  it('my delete is applied; keys I did not touch keep the newer value', () => {
    const d = tmp()
    try {
      writeFileSync(file(d), JSON.stringify({ boards: { a: 1, b: 1 } }))
      const mine = trackedLoad(file(d), 'boards')
      writeFileSync(file(d), JSON.stringify({ boards: { a: 1, b: 'newer' } }))
      delete mine.a
      trackedSave(file(d), 'boards', mine)
      assert.deepEqual(JSON.parse(readFileSync(file(d), 'utf8')).boards, { b: 'newer' })
    } finally { rmSync(d, { recursive: true, force: true }) }
  })
  it('a torn file is never written over, and the save says so', () => {
    const d = tmp()
    try {
      writeFileSync(file(d), '{"boards":{"a":')
      const mine = trackedLoad(file(d), 'boards')
      assert.deepEqual(mine, {})
      mine.x = 1
      assert.throws(() => trackedSave(file(d), 'boards', mine), /left as it is/)
      assert.equal(readFileSync(file(d), 'utf8'), '{"boards":{"a":')
    } finally { rmSync(d, { recursive: true, force: true }) }
  })
  it('two saves from one load: the second applies only what changed after the first', () => {
    const d = tmp()
    try {
      writeFileSync(file(d), JSON.stringify({ boards: {} }))
      const mine = trackedLoad(file(d), 'boards')
      mine.a = 1; trackedSave(file(d), 'boards', mine)
      writeFileSync(file(d), JSON.stringify({ boards: { a: 1, theirs: 1 } }))
      mine.b = 2; trackedSave(file(d), 'boards', mine)
      assert.deepEqual(JSON.parse(readFileSync(file(d), 'utf8')).boards, { a: 1, theirs: 1, b: 2 })
    } finally { rmSync(d, { recursive: true, force: true }) }
  })
  it('an object that never came from a load only adds', () => {
    const d = tmp()
    try {
      writeFileSync(file(d), JSON.stringify({ boards: { a: 1 } }))
      trackedSave(file(d), 'boards', { b: 2 })
      assert.deepEqual(JSON.parse(readFileSync(file(d), 'utf8')).boards, { a: 1, b: 2 })
    } finally { rmSync(d, { recursive: true, force: true }) }
  })
  it('seat history, two levels deep: another repository\'s and another seat\'s entries survive', () => {
    const d = tmp(); const f = join(d, 'seat-history.json')
    try {
      writeFileSync(f, JSON.stringify({ repos: { 'e:/a': { 1: { agent: AGENT } } } }))
      const mine = trackedLoad(f, 'repos')
      writeFileSync(f, JSON.stringify({ repos: { 'e:/a': { 1: { agent: AGENT }, 2: { agent: 'claude' } }, 'e:/b': { 3: { agent: 'codex' } } } }))
      mine['e:/a'][9] = { agent: AGENT }
      trackedSave(f, 'repos', mine, 2)
      const repos = JSON.parse(readFileSync(f, 'utf8')).repos
      assert.deepEqual(Object.keys(repos['e:/a']).sort(), ['1', '2', '9'])
      assert.deepEqual(repos['e:/b'], { 3: { agent: 'codex' } })
    } finally { rmSync(d, { recursive: true, force: true }) }
  })
  it('keeps other top-level fields of the file', () => {
    const d = tmp()
    try {
      writeFileSync(file(d), JSON.stringify({ boards: {}, version: 7 }))
      const mine = trackedLoad(file(d), 'boards'); mine.a = 1; trackedSave(file(d), 'boards', mine)
      assert.equal(JSON.parse(readFileSync(file(d), 'utf8')).version, 7)
    } finally { rmSync(d, { recursive: true, force: true }) }
  })
  it('applyChange at depth 1 replaces a changed entry whole', () => {
    assert.deepEqual(applyChange({ a: { x: 1, y: 'theirs' } }, { a: { x: 1 } }, { a: { x: 2 } }, 1), { a: { x: 2 } })
  })
})

describe('heldByOtherAgent / resumedBy', () => {
  for (const [name, e, want] of [
    ['my own object', { agent: AGENT, [FIELD]: 's' }, false],
    ['a Claude object', { agent: 'claude', sessionId: 's' }, true],
    ['a Claude object of an older plugin (no agent field)', { sessionId: 's' }, true],
    ['a Codex object', { agent: 'codex', threadId: 't' }, true],
    ['another of these plugins', { agent: AGENT === 'grok' ? 'kimi' : 'grok', x: 1 }, true],
    ['a bare directory', 'E:\\x', false],
    ['nothing', undefined, false],
  ]) it(`${name} → ${want}`, () => assert.equal(heldByOtherAgent(e, AGENT), want))
  it('resumed: newest session is mine', () => assert.equal(resumedBy({ sessions: [{ id: 's' }] }, 's'), true))
  it('not resumed: released', () => assert.equal(resumedBy({ sessions: [{ id: 's', releasedAt: 'x' }] }, 's'), false))
  it('not resumed: an older session is mine', () => assert.equal(resumedBy({ sessions: [{ id: 'o' }, { id: 's' }] }, 's'), false))
  it('not resumed: no session id', () => assert.equal(resumedBy({ sessions: [{ id: 's' }] }, null), false))
})

describe('mateLive: may that window lead a shared checkout?', () => {
  const setup = () => {
    const home = tmp()
    const ranyHome = join(home, '.rany-plugin')
    const claude = join(home, '.claude', 'plugins', 'data', 'rany-rany-plugins', 'sessions')
    mkdirSync(join(ranyHome, 'codex-sessions'), { recursive: true })
    const key = (sid) => createHash('sha256').update(sid).digest('hex').slice(0, 16)
    return {
      home, ranyHome,
      claudeFile: (sid, ext, body = '', agoMs = 0) => {
        mkdirSync(claude, { recursive: true })
        const f = join(claude, key(sid) + ext); writeFileSync(f, body)
        const t = new Date(Date.now() - agoMs); utimesSync(f, t, t)
      },
      codexThread: (threadId, agoMs, pid = 0) => writeFileSync(join(ranyHome, 'codex-sessions', `k-${threadId}.json`), JSON.stringify({ threadId, ts: Date.now() - agoMs, pid })),
      done: () => rmSync(home, { recursive: true, force: true }),
    }
  }
  const opts = (m, ownLive = () => true) => ({ agent: AGENT, sessionField: FIELD, ownLive, home: m.home, ranyHome: m.ranyHome })
  const CASES = [
    ['my own runtime, session open', (m) => ({ agent: AGENT, [FIELD]: 's' }), true, () => true],
    ['my own runtime, session lapsed', (m) => ({ agent: AGENT, [FIELD]: 's' }), false, () => false],
    ['a bare directory (cannot tell)', () => 'E:\\x', true],
    ['Claude, its process running', (m) => { m.claudeFile('c', '.owner', JSON.stringify({ pid: process.pid })); return { agent: 'claude', sessionId: 'c' } }, true],
    ['Claude, its process gone', (m) => { m.claudeFile('c', '.owner', JSON.stringify({ pid: 2 ** 22 + 5 })); m.claudeFile('c', '.busy'); return { agent: 'claude', sessionId: 'c' } }, false],
    ['Claude, tool call 2 min ago', (m) => { m.claudeFile('c', '.busy', '', 2 * 60_000); return { agent: 'claude', sessionId: 'c' } }, true],
    ['Claude, tool call 30 min ago', (m) => { m.claudeFile('c', '.busy', '', 30 * 60_000); return { agent: 'claude', sessionId: 'c' } }, false],
    ['Claude, listener pid dead', (m) => { m.claudeFile('c', '.pid', String(2 ** 22 + 6)); return { agent: 'claude', sessionId: 'c' } }, false],
    ['Claude of an older plugin (no files at all)', () => ({ agent: 'claude', sessionId: 'c' }), true],
    ['Codex, thread stamped now', (m) => { m.codexThread('t', 0); return { agent: 'codex', threadId: 't' } }, true],
    ['Codex, thread stale, no process', (m) => { m.codexThread('t', 60 * 60_000); return { agent: 'codex', threadId: 't' } }, false],
    ['Codex, thread stale, process running', (m) => { m.codexThread('t', 60 * 60_000, process.pid); return { agent: 'codex', threadId: 't' } }, true],
    ['Codex, thread unknown to the bridge', (m) => { m.codexThread('other', 0); return { agent: 'codex', threadId: 't' } }, false],
    ['nothing bound', () => undefined, false],
  ]
  for (const [name, entry, want, own] of CASES) {
    it(`${name} → ${want ? 'may lead' : 'may not'}`, () => {
      const m = setup()
      try { assert.equal(mateLive(entry(m), opts(m, own)), want) } finally { m.done() }
    })
  }
  it('leadOf: lowest live id; a dead self never leads', () => {
    assert.equal(leadOf({ agentId: '200' }, [{ agentId: '100' }]).agentId, '100')
    assert.equal(leadOf({ agentId: '200' }, [{ agentId: '300' }]).agentId, '200')
    assert.equal(leadOf({ agentId: '50' }, [{ agentId: '300' }], false).agentId, '300')
    assert.equal(leadOf({ agentId: '99' }, [{ agentId: '100' }]).agentId, '99', 'numbers, not text')
  })
})

// ── the real bridge ──────────────────────────────────────────────────────────────────────────────────────
const CH = '131517087410552832'
const norm = (p) => String(p).replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()
function textFrame(value) {
  const body = Buffer.from(JSON.stringify(value))
  const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
  return Buffer.concat([head, body])
}
function machine() {
  const home = tmp()
  const rany = join(home, '.rany-plugin')
  const dir = join(home, 'repos', 'game')
  mkdirSync(dir, { recursive: true }); mkdirSync(join(rany, `${AGENT}-sessions`), { recursive: true })
  return {
    home, rany, dir,
    bindings: (b) => writeFileSync(join(rany, 'bindings.json'), JSON.stringify({ boards: b })),
    readBindings: () => JSON.parse(readFileSync(join(rany, 'bindings.json'), 'utf8')).boards,
    history: (seats) => writeFileSync(join(rany, 'seat-history.json'), JSON.stringify({ repos: { [norm(dir)]: seats } })),
    readHistory: () => JSON.parse(readFileSync(join(rany, 'seat-history.json'), 'utf8')).repos,
    openSession: (sid, agoMs = 0) => writeFileSync(join(rany, `${AGENT}-sessions`, `${sid}.json`), JSON.stringify({ dir, sessionId: sid, ts: Date.now() - agoMs })),
    log: () => { try { return readFileSync(join(rany, 'routing.log'), 'utf8') } catch { return '' } },
    done: () => { try { rmSync(home, { recursive: true, force: true }) } catch { /* held */ } },
  }
}
const mine = (dir, sid, name = 'Seat') => ({ dir, agent: AGENT, [FIELD]: sid, ts: Date.now(), room: { channelId: CH, guildId: '1', name, invite: null } })
const message = (ids, extra = {}) => ({ channelId: CH, guildId: '1', messageId: String(Date.now()), authorId: '9', authorName: 'cons', content: 'ship it',
  named: true, targets: ids.map((id) => ({ agentId: id, name: `seat-${id}`, boardId: null })), ...extra })
const env = (m, port) => ({ ...process.env, HOME: m.home, USERPROFILE: m.home, RANY_PERSONA_TOKEN: 'test',
  RANY_API_URL: `http://127.0.0.1:${port}/api`, RANY_GATEWAY_URL: `ws://127.0.0.1:${port}/gateway` })

/** Run the daemon until the routing log holds `want` decisions for PERSONA_ROOM_MESSAGE; returns the "-> …" parts. */
async function daemon(m, events, { want = 1, ms = 6000 } = {}) {
  const server = createServer((req, res) => { req.resume(); req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end('{}') }) })
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.on('error', () => {})
    socket.on('data', () => {})
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.write(textFrame({ op: 0, t: 'READY', d: { userId: '1', persona: { displayName: 'Rainman' } } }))
    setTimeout(() => { for (const d of events) socket.write(textFrame({ op: 0, t: 'PERSONA_ROOM_MESSAGE', d })) }, 80)
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  const child = spawn(process.execPath, [bridge, '--daemon'], { cwd: m.home, stdio: 'ignore', env: env(m, server.address().port) })
  const decisions = () => m.log().split('\n').filter((l) => l.includes(' PERSONA_ROOM_MESSAGE ')).map((l) => l.split(' -> ').slice(1).join(' -> '))
  for (const end = Date.now() + ms; Date.now() < end && decisions().length < want;) await new Promise((ok) => setTimeout(ok, 80))
  await new Promise((ok) => setTimeout(ok, 400))
  child.kill(); server.closeAllConnections(); server.close()
  return decisions()
}
const toSession = (decisions) => decisions.map((x) => (x.match(/-> (\S+)/) ?? x.match(/^(?:dropped|drop FAILED|queued)\s*->?\s*(\S+)/) ?? [])[1] ?? x)

describe(`${AGENT} bridge: a room message reaches every session it names, and only a live one leads`, { concurrency: 3 }, () => {
  it('two sessions, one seat each, one message → both sessions, each once', async () => {
    const m = machine()
    try {
      m.bindings({ 200: mine(m.dir, 's-a', 'Popi'), 300: mine(m.dir, 's-b', 'Sando') }); m.openSession('s-a'); m.openSession('s-b')
      const d = await daemon(m, [message(['200', '300'])], { want: 2 })
      assert.equal(d.length, 2, d.join('\n'))
      assert.ok(d.some((x) => x.includes('s-a')) && d.some((x) => x.includes('s-b')), d.join('\n'))
    } finally { m.done() }
  })
  it('a Claude seat in the same message is left to Claude', async () => {
    const m = machine()
    try {
      m.bindings({ 200: { dir: m.dir, agent: 'claude', sessionId: 'c1', room: { channelId: CH } }, 300: mine(m.dir, 's-b') }); m.openSession('s-b')
      const d = await daemon(m, [message(['200', '300'])], { want: 2, ms: 2500 })
      assert.equal(d.length, 1, d.join('\n')); assert.match(d[0], /s-b/)
    } finally { m.done() }
  })
  it('everyone-message, a crashed Codex mate with the lower id → this session answers', async () => {
    const m = machine()
    try {
      m.bindings({ 100: { dir: m.dir, agent: 'codex', threadId: 'dead', room: { channelId: CH } }, 300: mine(m.dir, 's-b') }); m.openSession('s-b')
      mkdirSync(join(m.rany, 'codex-sessions'), { recursive: true })
      const d = await daemon(m, [message(['100', '300'], { named: false })])
      assert.equal(d.length, 1); assert.match(d[0], /s-b/); assert.doesNotMatch(d[0], /^skip/)
    } finally { m.done() }
  })
  it('everyone-message, a live Codex mate with the lower id → it leads, this session stays quiet', async () => {
    const m = machine()
    try {
      m.bindings({ 100: { dir: m.dir, agent: 'codex', threadId: 'alive', room: { channelId: CH } }, 300: mine(m.dir, 's-b') }); m.openSession('s-b')
      mkdirSync(join(m.rany, 'codex-sessions'), { recursive: true })
      writeFileSync(join(m.rany, 'codex-sessions', 'k-alive.json'), JSON.stringify({ threadId: 'alive', ts: Date.now() }))
      const d = await daemon(m, [message(['100', '300'], { named: false })])
      assert.equal(d.length, 1); assert.match(d[0], /^skip \(same checkout/)
    } finally { m.done() }
  })
})

// Audit round 2 (2027-01-02): what the first fixes got wrong.
describe(`${AGENT} bridge: idle windows, two seats of one session, a seat that moved here`, { concurrency: 3 }, () => {
  it('two windows idle for 25 minutes, everyone-message → exactly one answers (the lowest seat)', async () => {
    const m = machine()
    try {
      m.bindings({ 200: mine(m.dir, 's-a'), 300: mine(m.dir, 's-b') }); m.openSession('s-a', 25 * 60_000); m.openSession('s-b', 25 * 60_000)
      const d = await daemon(m, [message(['200', '300'], { named: false })], { want: 2 })
      const dropped = d.filter((x) => !x.startsWith('skip'))
      assert.equal(dropped.length, 1, d.join('\n')); assert.match(dropped[0], /s-a/)
    } finally { m.done() }
  })
  it('an idle window of this runtime with the lower seat still leads over a live Claude mate (Claude agrees)', async () => {
    const m = machine()
    try {
      m.bindings({ 100: mine(m.dir, 's-a'), 300: { dir: m.dir, agent: 'claude', sessionId: 'c1', room: { channelId: CH } } }); m.openSession('s-a', 25 * 60_000)
      const d = await daemon(m, [message(['100', '300'], { named: false })])
      assert.equal(d.length, 1); assert.match(d[0], /s-a/); assert.doesNotMatch(d[0], /^skip/)
    } finally { m.done() }
  })
  it('one session holding two seats of a checkout, first target not the lowest → answers once, as the lowest', async () => {
    const m = machine()
    try {
      m.bindings({ 200: mine(m.dir, 's-a', 'B'), 100: mine(m.dir, 's-a', 'A') }); m.openSession('s-a')
      const d = await daemon(m, [message(['200', '100'], { named: false })])
      assert.equal(d.length, 1, d.join('\n')); assert.match(d[0], /s-a/); assert.doesNotMatch(d[0], /^skip/)
    } finally { m.done() }
  })
  it('a Claude seat moved here with a wake link → seat history becomes this runtime\'s, and --rejoin takes it later', async () => {
    const m = machine()
    const server = createServer((req, res) => {
      req.resume(); req.on('end', () => {
        res.setHeader('content-type', 'application/json')
        res.end(req.url.includes('/rooms/join') ? JSON.stringify({ agentId: '500', channelId: CH, guildId: '1', name: 'wise guy', woke: true })
          : req.url.includes('/reattach') ? JSON.stringify({ agentId: '500', channelId: CH, guildId: '1', name: 'wise guy' }) : '{}')
      })
    })
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
    const run = (args) => new Promise((ok) => {
      const c = spawn(process.execPath, [bridge, ...args], { cwd: m.dir, env: env(m, server.address().port) })
      let out = ''; c.stdout.on('data', (b) => { out += b }); c.on('close', () => ok(out))
    })
    try {
      m.openSession('s-a'); m.bindings({})
      m.history({ 500: { agent: 'claude', channelId: CH, name: 'wise guy', sessions: [{ id: 'c1' }] } })
      await run(['--join', 'AbCdEfGh1234'])
      const h = m.readHistory()[norm(m.dir)][500]
      assert.equal(h.agent, AGENT); assert.equal(h.sessions[0].id, 's-a')
      assert.equal(m.readBindings()[500][FIELD], 's-a')
      m.bindings({}) // the window closed
      const out = await run(['--rejoin', '500'])
      assert.doesNotMatch(out, /belongs to a claude terminal/)
      assert.equal(m.readBindings()[500]?.[FIELD], 's-a')
    } finally { server.closeAllConnections(); server.close(); m.done() }
  })
})

describe(`${AGENT} bridge: --rejoin never takes another runtime's seat`, { concurrency: 3 }, () => {
  const rejoin = (m, id) => spawnSync(process.execPath, [bridge, '--rejoin', id], { cwd: m.dir, encoding: 'utf8', timeout: 15000, env: env(m, 9) })
  it('a seat seat-history records for Claude', () => {
    const m = machine()
    try {
      m.openSession('s-a'); m.bindings({})
      m.history({ 500: { agent: 'claude', channelId: CH, name: 'wise guy', sessions: [{ id: 'c1' }] } })
      const r = rejoin(m, '500')
      assert.match(r.stdout, /belongs to a claude terminal/)
      assert.deepEqual(m.readBindings(), {})
      assert.deepEqual(m.readHistory()[norm(m.dir)][500].sessions, [{ id: 'c1' }], 'Claude\'s conversations kept')
    } finally { m.done() }
  })
  it('a seat a Codex thread holds now', () => {
    const m = machine()
    try {
      m.openSession('s-a')
      const held = { dir: m.dir, agent: 'codex', threadId: 't', room: { channelId: CH } }
      m.bindings({ 500: held })
      const r = rejoin(m, '500')
      assert.match(r.stdout, /held by another open window/)
      assert.deepEqual(m.readBindings()[500], held)
    } finally { m.done() }
  })
})

// node --test plugins/codex-rany/scripts/bridge-routing.test.mjs
//
// The real bridge daemon against a fake gateway/API and a fake `codex queue`: which THREAD a room message is queued
// into when several seats of several runtimes share a machine and a checkout (bridge audit, 2027-01-02).
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const bridge = fileURLToPath(new URL('./bridge.mjs', import.meta.url))
const CH = '131517087410552832'
const norm = (p) => String(p).replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()

function textFrame(value) {
  const body = Buffer.from(JSON.stringify(value))
  const head = body.length < 126 ? Buffer.from([0x81, body.length])
    : body.length < 65536 ? Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
      : (() => { const b = Buffer.alloc(10); b[0] = 0x81; b[1] = 127; b.writeBigUInt64BE(BigInt(body.length), 2); return b })()
  return Buffer.concat([head, body])
}

/** A throwaway HOME with the shared plugin files, a checkout, and helpers to write them as the plugins do. */
function machine() {
  const home = mkdtempSync(join(tmpdir(), 'rany-bridge-'))
  const rany = join(home, '.rany-plugin')
  mkdirSync(join(rany, 'codex-sessions'), { recursive: true })
  const dir = join(home, 'repos', 'game')
  mkdirSync(dir, { recursive: true })
  const claudeSessions = join(home, '.claude', 'plugins', 'data', 'rany-rany-plugins', 'sessions')
  return {
    home, rany, dir,
    bindings: (boards) => writeFileSync(join(rany, 'bindings.json'), JSON.stringify({ boards })),
    readBindings: () => { try { return JSON.parse(readFileSync(join(rany, 'bindings.json'), 'utf8')).boards } catch { return null } },
    history: (seats) => writeFileSync(join(rany, 'seat-history.json'), JSON.stringify({ repos: { [norm(dir)]: seats } })),
    /** A Codex thread the bridge counts as open: its per-thread session file, fresh. */
    openThread: (threadId) => writeFileSync(join(rany, 'codex-sessions', `k-${threadId}.json`), JSON.stringify({ dir, threadId, ts: Date.now() })),
    /** The Claude plugin's state exists on this machine (so a Claude window's liveness can be told). */
    claudeInstalled: () => mkdirSync(claudeSessions, { recursive: true }),
    claudeBusy: (sid, agoMs) => {
      mkdirSync(claudeSessions, { recursive: true })
      const f = join(claudeSessions, createHash('sha256').update(sid).digest('hex').slice(0, 16) + '.busy')
      writeFileSync(f, '')
      const t = new Date(Date.now() - agoMs); utimesSync(f, t, t)
    },
    claudeOwner: (sid, pid) => {
      mkdirSync(claudeSessions, { recursive: true })
      writeFileSync(join(claudeSessions, createHash('sha256').update(sid).digest('hex').slice(0, 16) + '.owner'), JSON.stringify({ pid }))
    },
    claudeListening: (sid) => {
      mkdirSync(claudeSessions, { recursive: true })
      writeFileSync(join(claudeSessions, createHash('sha256').update(sid).digest('hex').slice(0, 16) + '.pid'), String(process.pid))
    },
    cleanup: () => { try { rmSync(home, { recursive: true, force: true }) } catch { /* held a moment */ } },
  }
}
const codexSeat = (dir, threadId, name = 'Codex') => ({ dir, agent: 'codex', threadId, ts: Date.now(), room: { channelId: CH, guildId: '1', name, invite: null } })
const claudeSeat = (dir, sessionId, name = 'Claude') => ({ dir, agent: 'claude', sessionId, ts: Date.now(), room: { channelId: CH, guildId: '1', name, invite: null } })
const message = (targets, extra = {}) => ({ channelId: CH, guildId: '1', messageId: String(Date.now()), authorId: '9', authorName: 'cons',
  content: 'ship it', named: true, targets: targets.map((id) => ({ agentId: id, name: `seat-${id}`, boardId: null })), ...extra })

/** Run the daemon until it has queued `want` messages (or `ms` pass); returns [{ thread, text }]. */
async function daemon(m, events, { want = 1, ms = 6000 } = {}) {
  const log = join(m.home, 'queued.jsonl')
  const codex = join(m.home, 'codex.cjs')
  writeFileSync(codex, `const a = process.argv; if (a[2] === 'queue') require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ thread: a[4], text: a[6] }) + '\\n')`)
  const server = createServer((req, res) => { req.resume(); req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end('{}') }) })
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.on('error', () => {})
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.write(textFrame({ op: 0, t: 'READY', d: { userId: '1', persona: { displayName: 'Rainman' } } }))
    setTimeout(() => { for (const d of events) socket.write(textFrame({ op: 0, t: 'PERSONA_ROOM_MESSAGE', d })) }, 50)
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  const port = server.address().port
  const child = spawn(process.execPath, [bridge, '--daemon'], { cwd: m.home, stdio: 'ignore', env: { ...process.env, HOME: m.home, USERPROFILE: m.home,
    RANY_PERSONA_TOKEN: 'test', RANY_API_URL: `http://127.0.0.1:${port}/api`, RANY_GATEWAY_URL: `ws://127.0.0.1:${port}/gateway`, RANY_CODEX_JS: codex } })
  const queued = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
  for (const end = Date.now() + ms; Date.now() < end && queued().length < want;) await new Promise((ok) => setTimeout(ok, 80))
  await new Promise((ok) => setTimeout(ok, want === 0 ? 1200 : 400)) // anything extra would show up now
  child.kill()
  server.closeAllConnections()
  server.close()
  return queued()
}

describe('bridge: a message naming several seats wakes every thread that holds one', { concurrency: 4 }, () => {
  it('two Codex threads, one seat each, one message → each thread queued once, for its own seat', async () => {
    const m = machine()
    try {
      m.bindings({ 200: codexSeat(m.dir, 'thread-a', 'Popi'), 300: codexSeat(m.dir, 'thread-b', 'Sando') })
      m.openThread('thread-a'); m.openThread('thread-b')
      const q = await daemon(m, [message(['200', '300'])], { want: 2 })
      assert.deepEqual(q.map((x) => x.thread).sort(), ['thread-a', 'thread-b'])
      assert.match(q.find((x) => x.thread === 'thread-a').text, /agentId[^0-9]*200\b/)
      assert.match(q.find((x) => x.thread === 'thread-b').text, /agentId[^0-9]*300\b/)
    } finally { m.cleanup() }
  })
  it('one thread holding two named seats is queued once', async () => {
    const m = machine()
    try {
      m.bindings({ 200: codexSeat(m.dir, 'thread-a', 'Popi'), 300: codexSeat(m.dir, 'thread-a', 'Sando') })
      m.openThread('thread-a')
      const q = await daemon(m, [message(['200', '300'])], { want: 2, ms: 2500 })
      assert.equal(q.length, 1)
    } finally { m.cleanup() }
  })
  it('a Claude seat in the same message is left to Claude', async () => {
    const m = machine()
    try {
      m.bindings({ 200: claudeSeat(m.dir, 'sess-1'), 300: codexSeat(m.dir, 'thread-b', 'Sando') })
      m.openThread('thread-b')
      const q = await daemon(m, [message(['200', '300'])], { want: 2, ms: 2500 })
      assert.deepEqual(q.map((x) => x.thread), ['thread-b'])
      assert.doesNotMatch(q[0].text, /agentId[^0-9]*200\b/)
    } finally { m.cleanup() }
  })
  it('a message naming only a Claude seat queues nothing', async () => {
    const m = machine()
    try {
      m.bindings({ 200: claudeSeat(m.dir, 'sess-1') })
      assert.deepEqual(await daemon(m, [message(['200'])], { want: 0, ms: 1500 }), [])
    } finally { m.cleanup() }
  })
})

describe('bridge: the checkout lead for an everyone-message must be a live window', { concurrency: 4 }, () => {
  // Codex seat 300 shares the checkout with a lower-id seat 100; an everyone-message goes to ONE of them.
  const CASES = [
    { id: 'Claude mate listening → it leads, Codex stays quiet', mate: (m) => { m.claudeListening('sess-1'); return claudeSeat(m.dir, 'sess-1') }, queued: false },
    { id: 'Claude mate whose last tool call was 30 min ago → Codex answers', mate: (m) => { m.claudeBusy('sess-1', 30 * 60_000); return claudeSeat(m.dir, 'sess-1') }, queued: true },
    { id: 'Claude mate whose Claude Code process is gone → Codex answers', mate: (m) => { m.claudeOwner('sess-1', 2 ** 22 + 77); m.claudeBusy('sess-1', 0); return claudeSeat(m.dir, 'sess-1') }, queued: true },
    { id: 'Claude mate in a 40-minute build (process running) → it keeps the lead', mate: (m) => { m.claudeOwner('sess-1', process.pid); m.claudeBusy('sess-1', 40 * 60_000); return claudeSeat(m.dir, 'sess-1') }, queued: false },
    { id: 'Claude mate of an older plugin (left no files) → it keeps the lead', mate: (m) => { m.claudeInstalled(); return claudeSeat(m.dir, 'sess-1') }, queued: false },
    { id: 'no Claude plugin state on this machine → unknown, the mate keeps the lead', mate: (m) => claudeSeat(m.dir, 'sess-1'), queued: false },
    { id: 'Codex mate whose thread is open → it leads', mate: (m) => { m.openThread('thread-mate'); return codexSeat(m.dir, 'thread-mate') }, queued: 'mate' },
    { id: 'Codex mate whose thread is gone → this thread answers', mate: (m) => codexSeat(m.dir, 'thread-mate'), queued: true },
  ]
  for (const c of CASES) {
    it(c.id, async () => {
      const m = machine()
      try {
        m.bindings({ 100: c.mate(m), 300: codexSeat(m.dir, 'thread-me', 'Sando') })
        m.openThread('thread-me')
        const q = await daemon(m, [message(['100', '300'], { named: false })], { want: 1, ms: c.queued === true ? 6000 : 2500 })
        if (c.queued === true) assert.deepEqual(q.map((x) => x.thread), ['thread-me'])
        else if (c.queued === 'mate') assert.deepEqual(q.map((x) => x.thread), ['thread-mate'])
        else assert.deepEqual(q, [])
      } finally { m.cleanup() }
    })
  }
})

describe('bridge: a seat bound to no thread is never written', { concurrency: 2 }, () => {
  it('--join with no known thread refuses, and bindings.json gains no bare directory', async () => {
    const m = machine()
    try {
      m.bindings({})
      const server = createServer((req, res) => { req.resume(); req.on('end', () => { res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(req.url.endsWith('/rooms/join') ? { agentId: '555', channelId: CH, guildId: '1', name: 'x' } : {})) }) })
      await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
      const r = spawnSync(process.execPath, [bridge, '--join', 'AbCdEfGh1234'], { cwd: m.dir, encoding: 'utf8', timeout: 15000,
        env: { ...process.env, HOME: m.home, USERPROFILE: m.home, RANY_PERSONA_TOKEN: 'test', RANY_API_URL: `http://127.0.0.1:${server.address().port}/api` } })
      server.close()
      assert.match(r.stdout, /does not know its own id yet/)
      assert.deepEqual(m.readBindings(), {})
    } finally { m.cleanup() }
  })
})

describe('bridge: a closed seat that another window holds now is not woken', { concurrency: 2 }, () => {
  it('server-agent mention of a seat a Claude window took back → nothing queued into the stale thread', async () => {
    const m = machine()
    try {
      m.history({ 7: { channelId: CH, guildId: '1', name: 'Popi', agent: 'codex', dir: m.dir, sessions: [{ id: 'thread-old' }] } })
      m.bindings({ 7: claudeSeat(m.dir, 'sess-claude', 'Popi') })
      const q = await daemon(m, [message(['7'], { serverMention: { channelId: '200', guildId: '1', messageId: '55' } })], { want: 0, ms: 2500 })
      assert.deepEqual(q, [])
    } finally { m.cleanup() }
  })
})

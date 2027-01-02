// A test bench for the REAL listener (listen.mjs), not a copy of its decisions.
//
// Which window wakes for which seat is decided across two processes and four files on disk — bindings.json,
// seat-history.json, the per-session pid files, the plugin's state folder — and the bugs of 2027-01-02 lived exactly
// there: a Claude window answered in a Codex seat's name, and `claude --resume` landed in a different room each time.
// A unit test of a helper cannot see those. So each case here builds a throwaway machine — a HOME, a plugin data
// folder, a checkout — writes the files the way the two plugins write them, starts listen.mjs as Claude Code would
// (the same environment variables), serves it a fake RANY API and a fake gateway, sends it one event, and reads what
// it did: woke with which prompt, stayed quiet, took which seat back, called which endpoints.
//
// Nothing here touches the network beyond 127.0.0.1, the real HOME, or the real plugin state.

import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
// RANY_LISTEN_UNDER_TEST runs the same cases against another copy (an older listen.mjs, to prove a case fails there).
export const LISTEN = process.env.RANY_LISTEN_UNDER_TEST || join(HERE, 'listen.mjs')

/** The persona user id the fake gateway's READY names; room events come "from" other users. */
export const PERSONA_USER = '82797092677877760'

// ── a minimal RFC 6455 server: text frames only, which is all the gateway speaks ────────────────────────────
function acceptKey(key) {
  return createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
}
function encodeFrame(text) {
  const payload = Buffer.from(text, 'utf8')
  const len = payload.length
  const head = len < 126 ? Buffer.from([0x81, len])
    : len < 65536 ? Buffer.from([0x81, 126, len >> 8, len & 255])
      : (() => { const b = Buffer.alloc(10); b[0] = 0x81; b[1] = 127; b.writeBigUInt64BE(BigInt(len), 2); return b })()
  return Buffer.concat([head, payload])
}
function decodeFrames(buf) {
  const out = []
  let off = 0
  while (buf.length - off >= 2) {
    const op = buf[off] & 0x0f
    let len = buf[off + 1] & 0x7f
    const masked = (buf[off + 1] & 0x80) !== 0
    let p = off + 2
    if (len === 126) { if (buf.length - p < 2) break; len = buf.readUInt16BE(p); p += 2 }
    else if (len === 127) { if (buf.length - p < 8) break; len = Number(buf.readBigUInt64BE(p)); p += 8 }
    const mask = masked ? buf.subarray(p, p + 4) : null
    if (masked) p += 4
    if (buf.length - p < len) break
    const data = Buffer.from(buf.subarray(p, p + len))
    if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4]
    out.push({ op, text: data.toString('utf8') })
    off = p + len
  }
  return { frames: out, rest: buf.subarray(off) }
}

/**
 * One fake RANY: an HTTP API on /api and a gateway on /gateway, both on one random 127.0.0.1 port. Every API call
 * is recorded; `routes` answers the ones a case cares about (path → body, or a function of the request).
 */
export async function startRany({ routes = {}, ready = {} } = {}) {
  const calls = []
  const sockets = new Set()
  const onIdentify = []
  const identifies = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => { raw += d })
    req.on('end', () => {
      let body = null
      try { body = raw ? JSON.parse(raw) : null } catch { body = raw }
      const path = req.url.replace(/^\/api/, '').split('?')[0]
      calls.push({ method: req.method, path, body, headers: req.headers })
      const hit = Object.entries(routes).find(([pattern]) => new RegExp('^' + pattern + '$').test(path))
      let out = hit ? (typeof hit[1] === 'function' ? hit[1]({ path, body, method: req.method }) : hit[1]) : {}
      let status = 200
      if (out && typeof out === 'object' && '__status' in out) { status = out.__status; out = out.body ?? {} }
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(out ?? {}))
    })
  })
  server.on('upgrade', (req, socket) => {
    socket.write(['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey(req.headers['sec-websocket-key'])}`, '', ''].join('\r\n'))
    sockets.add(socket)
    let rest = Buffer.alloc(0)
    const send = (obj) => { try { socket.write(encodeFrame(JSON.stringify(obj))) } catch { /* gone */ } }
    socket.on('data', (chunk) => {
      const { frames, rest: r } = decodeFrames(Buffer.concat([rest, chunk]))
      rest = r
      for (const f of frames) {
        if (f.op === 8) { try { socket.end() } catch { /* gone */ } continue }
        if (f.op !== 1) continue
        let msg
        try { msg = JSON.parse(f.text) } catch { continue }
        if (msg.op === 2) {
          identifies.push(msg.d)
          send({ op: 0, t: 'READY', d: { userId: PERSONA_USER, persona: { displayName: 'Rainman' }, ...ready } })
          for (const fn of onIdentify.splice(0)) fn(send)
        }
      }
    })
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => sockets.delete(socket))
    send({ op: 1, d: { heartbeatInterval: 30000 } })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  return {
    apiUrl: `http://127.0.0.1:${port}/api`,
    gatewayUrl: `ws://127.0.0.1:${port}/gateway`,
    calls,
    /** Every gateway Identify payload the listener sent. */
    identifies,
    /** Called with a `send` once the listener has identified (READY went out). */
    whenIdentified: (fn) => onIdentify.push(fn),
    close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()) }),
  }
}

// ── a throwaway machine ─────────────────────────────────────────────────────────────────────────────────────

/** A HOME with the plugin's files, a plugin data folder and checkouts — written as the plugins write them. */
export function makeMachine() {
  const root = mkdtempSync(join(tmpdir(), 'rany-listen-'))
  const home = join(root, 'home')
  const data = join(root, 'plugin-data')
  const rany = join(home, '.rany-plugin')
  mkdirSync(rany, { recursive: true })
  mkdirSync(data, { recursive: true })
  // prepareTerm() would start `npm install` for node-pty in a fresh HOME; a present package stops it.
  mkdirSync(join(rany, 'term', 'node_modules', 'node-pty'), { recursive: true })
  writeFileSync(join(rany, 'term', 'node_modules', 'node-pty', 'package.json'), '{}')
  const m = {
    root, home, data, rany,
    /** A checkout directory, created. */
    dir(name) { const d = join(root, 'repos', name); mkdirSync(d, { recursive: true }); return d },
    writeJson(rel, obj) { const f = join(rany, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(obj, null, 2)) },
    readJson(rel) { try { return JSON.parse(readFileSync(join(rany, rel), 'utf8')) } catch { return null } },
    bindings(boards) { m.writeJson('bindings.json', { boards }) },
    readBindings() { return m.readJson('bindings.json')?.boards ?? {} },
    seatHistory(repos) { m.writeJson('seat-history.json', { repos }) },
    readSeatHistory() { return m.readJson('seat-history.json')?.repos ?? {} },
    /** Mark a Claude session as an OPEN window (its listener's pid file names a live process). */
    liveSession(sid, pid = process.pid) {
      const f = join(data, 'sessions', createHash('sha256').update(String(sid)).digest('hex').slice(0, 16) + '.pid')
      mkdirSync(dirname(f), { recursive: true })
      writeFileSync(f, String(pid))
    },
    /** Mark a Claude session as BUSY mid-turn: no listener, but a tool call `agoMs` ago (its PostToolUse beat). */
    busySession(sid, agoMs = 0) {
      const f = join(data, 'sessions', createHash('sha256').update(String(sid)).digest('hex').slice(0, 16) + '.busy')
      mkdirSync(dirname(f), { recursive: true })
      writeFileSync(f, '')
      const t = new Date(Date.now() - agoMs)
      utimesSync(f, t, t)
    },
    /** The session's window is Claude Code process `pid` (what noteOwner records). */
    ownerSession(sid, pid = process.pid) {
      const f = join(data, 'sessions', createHash('sha256').update(String(sid)).digest('hex').slice(0, 16) + '.owner')
      mkdirSync(dirname(f), { recursive: true })
      writeFileSync(f, JSON.stringify({ pid, ts: Date.now() }))
    },
    ownerFile(sid) { return join(data, 'sessions', createHash('sha256').update(String(sid)).digest('hex').slice(0, 16) + '.owner') },
    /** The machine's active-window mark names `sid` (the window that last finished a turn). */
    activeWindow(sid) { writeFileSync(join(data, 'active-session.json'), JSON.stringify({ sessionId: sid, ts: Date.now() })) },
    busyFile(sid) { return join(data, 'sessions', createHash('sha256').update(String(sid)).digest('hex').slice(0, 16) + '.busy') },
    pidFile(sid) { return join(data, 'sessions', createHash('sha256').update(String(sid)).digest('hex').slice(0, 16) + '.pid') },
    /** A Codex thread the bridge counts as open (or not): its per-thread session file, stamped `agoMs` ago. */
    codexThread(dir, threadId, agoMs = 0, pid = 0) {
      m.writeJson(join('codex-sessions', `k-${threadId}.json`), { dir, threadId, ts: Date.now() - agoMs, pid })
    },
    /** A session that already had its once-per-session reminder (a turn after the first). */
    reminded(sid, dir) {
      // listen.mjs keys its per-project state by the directory exactly as Claude Code passes it.
      const f = join(data, 'projects', createHash('sha256').update(dir).digest('hex').slice(0, 16), 'reminded.json')
      mkdirSync(dirname(f), { recursive: true })
      let cur = {}
      try { cur = JSON.parse(readFileSync(f, 'utf8')) } catch { /* first */ }
      cur[sid] = true
      writeFileSync(f, JSON.stringify(cur))
    },
    config(obj) { writeFileSync(join(data, 'rany.json'), JSON.stringify(obj)) },
    routingLog() { try { return readFileSync(join(rany, 'routing.log'), 'utf8') } catch { return '' } },
    cleanup() { try { rmSync(root, { recursive: true, force: true }) } catch { /* Windows may hold a file a moment */ } },
  }
  return m
}

/** The listener's own path key: slashes folded, no trailing slash, lower case. */
export const norm = (p) => String(p).replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()

/**
 * Run listen.mjs once, as a Claude Code hook would, in `dir` as session `sid`. Resolves when it exits (a wake, a
 * quiet exit) or, for the listening case, once `settle` says the event was decided — then the process is stopped.
 * Returns { code, out, err, woke, calls }.
 */
export async function runListener(m, rany, {
  dir, sid, args = [], env = {}, stdin = null, events = [], settleOn = null, timeoutMs = 8000,
} = {}) {
  const childEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(RANY_|CLAUDE_)/.test(k))),
    HOME: m.home, USERPROFILE: m.home,
    CLAUDE_PLUGIN_DATA: m.data, CLAUDE_CONFIG_DIR: join(m.home, '.claude'),
    CLAUDE_PROJECT_DIR: dir,
    RANY_API_URL: rany.apiUrl, RANY_GATEWAY_URL: rany.gatewayUrl, RANY_PERSONA_TOKEN: 'rany_persona_test',
    RANY_OWNER_LOOKUP: 'off', // the process-list lookup costs a second per run; cases write .owner themselves
    ...(sid ? { CLAUDE_CODE_SESSION_ID: sid } : {}),
    ...env,
  }
  if (events.length) rany.whenIdentified((send) => setTimeout(() => {
    for (const [t, d] of events) send({ op: 0, t, d })
  }, 30))
  const child = spawn(process.execPath, [LISTEN, ...args], { cwd: dir, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  let err = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { err += d })
  if (stdin != null) child.stdin.end(typeof stdin === 'string' ? stdin : JSON.stringify(stdin))
  else child.stdin.end()
  const logStart = m.routingLog().length
  return await new Promise((resolve) => {
    let finished = false
    const finish = (code) => {
      if (finished) return
      finished = true
      clearInterval(poll)
      clearTimeout(timer)
      resolve({ code, out, err, woke: code === 2, log: m.routingLog().slice(logStart) })
    }
    child.on('exit', (code) => finish(code))
    // A decided event that WOKE the session lets the process finish on its own (it is writing the prompt and
    // exiting 2); one that did not is stopped here, since a listener that heard nothing keeps listening.
    const poll = setInterval(() => {
      const log = m.routingLog().slice(logStart)
      if (settleOn && settleOn(log) && !/-> (wake|joined)\b|exit: waking/.test(log)) {
        setTimeout(() => { try { child.kill() } catch { /* gone */ } finish('settled') }, 60)
      }
    }, 40)
    const timer = setTimeout(() => { try { child.kill() } catch { /* gone */ } finish('timeout') }, timeoutMs)
  })
}

/** A routing.log line for this event type was written after it (the decision is made, whatever it was). */
export const decided = (type, n = 1) => (log) => log.split('\n').filter((l) => l.includes(` ${type} `) && l.includes('->')).length >= n

// ── the shapes the two plugins write ───────────────────────────────────────────────────────────────────────

/** A Claude seat binding, as listen.mjs writes it on join / take-back. */
export const claudeSeat = (dir, sid, channelId, name = 'Seat') =>
  ({ dir, agent: 'claude', sessionId: sid, ts: Date.now(), room: { channelId, guildId: '1', name, roomName: 'room', invite: null } })
/** A Codex seat binding, as bridge.mjs writes it when it knows its thread. */
export const codexSeat = (dir, threadId, channelId, name = 'Codex') =>
  ({ dir, agent: 'codex', threadId, ts: Date.now(), room: { channelId, guildId: '1', name, invite: null } })
/** A seat-history entry. `sessions` newest first. */
export const history = (agent, channelId, name, { sessions = [], lastJoined = '2027-01-01T00:00:00.000Z', dir = null } = {}) =>
  ({ channelId, guildId: '1', name, agent, dir, lastJoined, roomName: 'room', sessions })

/** A room message as the gateway sends it, aimed at `targets` (seats). */
export const roomMessage = (channelId, targets, extra = {}) => ['PERSONA_ROOM_MESSAGE', {
  channelId, guildId: '1', messageId: randomBytes(6).readUIntBE(0, 6).toString(), authorId: '69175202067513344',
  authorName: 'cons', content: 'hello', named: true, targets, ...extra,
}]
export const target = (agentId, name = 'Seat') => ({ agentId: String(agentId), name, boardId: null })

/** The reattach endpoint's answer: the seat comes back. */
export const reattachOk = (agentId, channelId, name = 'Seat') => ({ agentId: String(agentId), channelId, guildId: '1', name, roomName: 'room', state: 'active' })

export { existsSync }

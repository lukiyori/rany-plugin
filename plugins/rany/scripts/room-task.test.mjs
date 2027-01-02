// node --test plugins/rany/scripts/room-task.test.mjs
//
// ROOM-93: the real listener against a fake gateway. A one-seat session hands each room, and each server channel or
// thread it was mentioned in, to a background sub-agent of its own.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const listen = fileURLToPath(new URL('./listen.mjs', import.meta.url))
const SID = 'room-task-test'
const SEAT = '7'
const ROOM = '100'

function home({ agents, settings } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'rany-room-task-'))
  const write = (name, value) => writeFileSync(join(dir, '.rany-plugin', name), JSON.stringify(value))
  mkdirSync(join(dir, '.rany-plugin'), { recursive: true })
  mkdirSync(join(dir, 'data'))
  write('bindings.json', { boards: { [SEAT]: { dir, agent: 'claude', sessionId: SID, ts: 1, room: { channelId: ROOM, name: 'Sando' } } } })
  if (agents) write('conductor.json', { sessions: { [SID]: { since: 1, agents, ledger: {}, single: true } } })
  if (settings) writeFileSync(join(dir, 'data', 'rany.json'), JSON.stringify(settings))
  return dir
}
const envOf = (dir, port = 9) => ({ ...process.env, HOME: dir, USERPROFILE: dir, CLAUDE_CODE_SESSION_ID: SID,
  CLAUDE_PROJECT_DIR: dir, CLAUDE_PLUGIN_DATA: join(dir, 'data'), RANY_PERSONA_TOKEN: 'test',
  RANY_API_URL: `http://127.0.0.1:${port}/api`, RANY_GATEWAY_URL: `ws://127.0.0.1:${port}/gateway` })
const command = (dir, ...args) =>
  spawnSync(process.execPath, [listen, ...args], { env: envOf(dir), cwd: dir, encoding: 'utf8', timeout: 20000 }).stdout

/** One unmasked text frame, as a server sends it. */
function textFrame(value) {
  const body = Buffer.from(JSON.stringify(value))
  const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
  return Buffer.concat([head, body])
}

/** What the listener prints when the gateway delivers one room message. */
async function wake(dir, message) {
  const server = createServer((_, res) => { res.setHeader('content-type', 'application/json'); res.end('{}') })
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.on('error', () => {})
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.write(textFrame({ op: 0, t: 'READY', d: { userId: '1', persona: { displayName: 'Sando' } } }))
    socket.write(textFrame({ op: 0, t: 'PERSONA_ROOM_MESSAGE', d: { channelId: ROOM, messageId: '55', authorId: '9',
      content: 'how is it going?', addressed: true, named: true, targets: [{ agentId: SEAT, name: 'Sando', ownerUserId: '9' }], ...message } }))
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  const child = spawn(process.execPath, [listen], { env: envOf(dir, server.address().port), cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] })
  child.stdin.end('{}')
  let out = ''
  child.stdout.setEncoding('utf8').on('data', (s) => { out += s })
  const timer = setTimeout(() => child.kill(), 20000)
  await new Promise((ok) => child.on('exit', ok))
  clearTimeout(timer)
  server.closeAllConnections()
  server.close()
  return out
}
const mention = (channelId) => ({ serverMention: { channelId, guildId: '5', messageId: '55' } })

test('a room message goes to a background sub-agent, also when the terminal holds one seat', async () => {
  const out = await wake(home(), {})
  assert.match(out, /do NOT do this room's work in the main thread/)
  assert.match(out, /--brief 7`/)
  assert.match(out, /EVENT for room-7 ─/)
  assert.match(out, /how is it going\?/)
})

test('a mention in a server channel has its own sub-agent, apart from the room and from other channels', async () => {
  const dir = home({ agents: { 7: 'agent-room', '7@200': 'agent-200' } })
  const known = await wake(dir, mention('200'))
  assert.match(known, /room-7-in-200 = agent-200\): SendMessage/)
  assert.doesNotMatch(known, /agent-room/)
  const fresh = await wake(dir, mention('300'))
  assert.match(fresh, /--brief 7@300`/)
  assert.doesNotMatch(fresh, /agent-200|agent-room/)
})

test('"wake.background": false keeps the room in the main thread', async () => {
  const out = await wake(home({ settings: { wake: { background: false } } }), {})
  assert.match(out, /how is it going\?/)
  assert.doesNotMatch(out, /RANY CONDUCTOR/)
})

test('a one-seat session records a sub-agent per channel and does not become a conductor by it', () => {
  const dir = home()
  assert.match(command(dir, '--conduct-agent', '7@200', 'agent-200'), /seat 7@200 → sub-agent agent-200/)
  assert.match(command(dir, '--ledger', '7@200', 'answered'), /ledger for seat 7@200 updated/)
  assert.match(command(dir, '--conduct-agent', '8', 'x'), /for a seat this session holds/)
  assert.match(command(dir, '--conduct'), /not a conductor/)
  const brief = command(dir, '--brief', '7@200')
  assert.match(brief, /People talk to you in SERVER channel 200/)
  assert.match(brief, /\.rany-wt[\\/]7-200/)
})

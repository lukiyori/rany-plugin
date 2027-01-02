// node --test plugins/codex-rany/scripts/closed-seat.test.mjs
//
// ROOM-84: the real bridge daemon against a fake gateway, API and `codex queue`. A server agent's mention reaches the
// thread its seat was last worked in although that terminal is closed, and waits there.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const bridge = fileURLToPath(new URL('./bridge.mjs', import.meta.url))
const MENTION = { channelId: '100', messageId: '55', authorId: '9', content: 'draw the raccoons', addressed: true, named: true,
  targets: [{ agentId: '7', name: 'Popi', ownerUserId: '9' }], serverMention: { channelId: '200', guildId: '5', messageId: '55' } }

function textFrame(value) {
  const body = Buffer.from(JSON.stringify(value))
  const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
  return Buffer.concat([head, body])
}

/** Run the daemon; returns what it queued ([{ thread, text }]) and which receipts it set. `held` = the seat's inbox. */
async function run({ events = [], held = [], taken = 1, until = (q) => q.length > 0, ms = 15000 }) {
  const home = mkdtempSync(join(tmpdir(), 'rany-closed-seat-'))
  mkdirSync(join(home, '.rany-plugin'))
  // The closed terminal: no binding, only the seat history.
  writeFileSync(join(home, '.rany-plugin', 'seat-history.json'), JSON.stringify({ repos: { [home]: { 7: {
    channelId: '100', guildId: '5', name: 'Popi', agent: 'codex', dir: home, sessions: [{ id: 'thread-new' }, { id: 'thread-old' }] } } } }))
  const log = join(home, 'queued.jsonl')
  const codex = join(home, 'codex.cjs')
  writeFileSync(codex, `const a = process.argv; if (a[2] === 'queue') require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ thread: a[4], text: a[6] }) + '\\n')`)
  const receipts = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c }).on('end', () => {
      res.setHeader('content-type', 'application/json')
      if (req.url.endsWith('/receipts')) { receipts.push(JSON.parse(body)); return res.end(JSON.stringify({ updated: taken })) }
      res.end(JSON.stringify(req.url.endsWith('/rooms/7/inbox') ? { messages: held.map((payload) => ({ messageId: payload.messageId, payload })) } : {}))
    })
  })
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.on('error', () => {})
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.write(textFrame({ op: 0, t: 'READY', d: { userId: '1', persona: { displayName: 'Rainman' } } }))
    for (const d of events) socket.write(textFrame({ op: 0, t: 'PERSONA_ROOM_MESSAGE', d }))
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  const port = server.address().port
  const child = spawn(process.execPath, [bridge, '--daemon'], { cwd: home, stdio: 'ignore', env: { ...process.env, HOME: home, USERPROFILE: home,
    RANY_PERSONA_TOKEN: 'test', RANY_API_URL: `http://127.0.0.1:${port}/api`, RANY_GATEWAY_URL: `ws://127.0.0.1:${port}/gateway`,
    RANY_CODEX_JS: codex, RANY_CLOSED_SEAT_WAIT_MS: '200' } })
  const queued = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [])
  for (const end = Date.now() + ms; Date.now() < end && !until(queued(), receipts);) await new Promise((ok) => setTimeout(ok, 100))
  await new Promise((ok) => setTimeout(ok, 500)) // anything queued twice would show up now
  child.kill()
  server.closeAllConnections()
  server.close()
  return { queued: queued(), receipts }
}

test('a mention of a server agent with a closed terminal waits in the thread it last worked in', async () => {
  const { queued, receipts } = await run({ events: [MENTION] })
  assert.equal(queued.length, 1)
  assert.equal(queued[0].thread, 'thread-new')
  assert.match(queued[0].text, /draw the raccoons/)
  assert.deepEqual(receipts[0], { messageIds: ['55'], state: 'taken' })
})

test('an open terminal that took it first keeps it', async () => {
  const { queued, receipts } = await run({ events: [MENTION], taken: 0, until: (_, r) => r.length > 0 })
  assert.equal(receipts.length, 1)
  assert.equal(queued.length, 0)
})

test('a mention that came while the computer was off is fetched on connect; old room messages are not', async () => {
  const { queued } = await run({ held: [{ ...MENTION, messageId: '54', serverMention: undefined, content: 'old room message' }, MENTION] })
  assert.equal(queued.length, 1)
  assert.match(queued[0].text, /draw the raccoons/)
})

test('a room message, not a mention, still does not go to a closed terminal', async () => {
  const { queued } = await run({ events: [{ ...MENTION, serverMention: undefined }], ms: 2500 })
  assert.equal(queued.length, 0)
})

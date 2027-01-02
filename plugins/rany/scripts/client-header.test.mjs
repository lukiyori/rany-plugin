// node --test plugins/rany/scripts/client-header.test.mjs
// ADR-148 phase 1: every plugin names itself and its version to the server — `X-Rany-Client: <plugin>/<semver>` on
// HTTP and `client:{name, version}` in the gateway Identify — so the server can tell which runtime at which version
// is calling (Claude at 0.76 while Grok is at 0.2 is normal). Covers all six plugins from here, since the server
// rule is one rule: the Claude listener and three MCP/daemon paths are run for real, the rest is read from source.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startRany, makeMachine, runListener, decided, roomMessage, target, claudeSeat } from './listen-harness.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGINS = join(HERE, '..', '..')
const read = (...p) => readFileSync(join(PLUGINS, ...p), 'utf8')
const json = (...p) => JSON.parse(read(...p))
// The same shape the server accepts (Rany.Shared.Net.PluginClient): a known name and a plain semver.
const SEMVER = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})(?:-[0-9A-Za-z.-]{1,32})?$/

const VERSIONS = {
  'rany-claude': json('rany', '.claude-plugin', 'plugin.json').version,
  'rany-codex': json('codex-rany', '.codex-plugin', 'plugin.json').version,
  'rany-gemini': json('gemini-rany', 'version.json').version,
  'rany-grok': json('grok-rany', 'version.json').version,
  'rany-kimi': json('kimi-rany', 'version.json').version,
  'rany-zcode': json('zcode-rany', 'version.json').version,
}

describe('every plugin version is one the server can read', () => {
  for (const [name, v] of Object.entries(VERSIONS)) it(`${name} ${v}`, () => assert.match(v, SEMVER))
})

describe('Claude Code: the MCP server and the listener say rany-claude/<version>', () => {
  it('.mcp.json sends X-Rany-Client equal to plugin.json (publish-plugin.sh also stamps it)', () => {
    const headers = json('rany', '.mcp.json').mcpServers.rany.headers
    assert.equal(headers['X-Rany-Client'], `rany-claude/${VERSIONS['rany-claude']}`)
    assert.ok(headers.Authorization, 'the token header is still there')
  })

  it('the listener identifies to the gateway with client {name, version}, and its API calls carry the header', async () => {
    const m = makeMachine()
    const rany = await startRany({ routes: { '/personas/@self/rooms/[0-9]+/reattach': { agentId: '900', channelId: '1', guildId: '1', name: 'Seat' } } })
    try {
      const dir = m.dir('game')
      m.bindings({ 900: claudeSeat(dir, 'me', '1') })
      m.reminded('me', dir)
      await runListener(m, rany, { dir, sid: 'me', events: [roomMessage('1', [target(900)])], settleOn: decided('PERSONA_ROOM_MESSAGE') })
      assert.ok(rany.identifies.length >= 1, 'the listener identified')
      for (const d of rany.identifies) assert.deepEqual(d.client, { name: 'rany-claude', version: VERSIONS['rany-claude'] })
      assert.ok(rany.calls.length > 0, 'the listener called the API')
      for (const c of rany.calls) assert.equal(c.headers['x-rany-client'], `rany-claude/${VERSIONS['rany-claude']}`, `${c.method} ${c.path}`)
    } finally { await rany.close(); m.cleanup() }
  })
})

// ── the other plugins, read from source: each request with the persona token names the plugin ───────────────────
const SOURCES = [
  ['rany-claude', 'rany/scripts/listen.mjs'],
  ['rany-codex', 'codex-rany/scripts/bridge.mjs'],
  ...['gemini', 'grok', 'kimi', 'zcode'].flatMap((p) => [[`rany-${p}`, `${p}-rany/scripts/bridge.mjs`], [`rany-${p}`, `${p}-rany/scripts/mcp-proxy.mjs`]]),
]
describe('every daemon and proxy request with the persona token carries X-Rany-Client', () => {
  for (const [name, file] of SOURCES) {
    it(`${file}`, () => {
      const src = read(...file.split('/')).replace(/\r\n/g, '\n')
      const sites = src.split('\n').map((l, i) => [l, i]).filter(([l]) => /authorization: `Bearer \$\{/.test(l))
      assert.ok(sites.length > 0, 'found the request headers')
      for (const [l, i] of sites) {
        // The header sits on the same line, or on the next one in a multi-line header object.
        const near = l + '\n' + (src.split('\n')[i + 1] ?? '')
        assert.match(near, /'x-rany-client'/, `line ${i + 1}: ${l.trim()}`)
      }
      if (file.endsWith('mcp-proxy.mjs')) assert.match(src, new RegExp(`rany-${name.slice(5)}/`))
      else {
        assert.match(src, new RegExp(`const CLIENT_NAME = '${name}'`))
        assert.match(src, /op: OP\.Identify, d: \{[^}]*client: \{ name: CLIENT_NAME, version: VERSION \}/)
      }
    })
  }
})

// ── the four stdio MCP proxies, run for real ──────────────────────────────────────────────────────────────────
describe('the stdio MCP proxies (Gemini, Grok, Kimi, Z Code) send rany-<plugin>/<version.json>', () => {
  for (const p of ['gemini', 'grok', 'kimi', 'zcode']) {
    it(`${p}-rany/scripts/mcp-proxy.mjs`, async () => {
      const seen = []
      const server = createServer((req, res) => { req.resume(); req.on('end', () => {
        seen.push(req.headers)
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }))
      }) })
      await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
      const home = mkdtempSync(join(tmpdir(), 'rany-proxy-'))
      try {
        const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^RANY_/.test(k))),
          HOME: home, USERPROFILE: home, RANY_API_URL: `http://127.0.0.1:${server.address().port}/api`, RANY_PERSONA_TOKEN: 'rany_persona_test' }
        const child = spawn(process.execPath, [join(PLUGINS, `${p}-rany`, 'scripts', 'mcp-proxy.mjs')], { env, stdio: ['pipe', 'pipe', 'pipe'] })
        const answered = new Promise((ok) => child.stdout.once('data', ok))
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n')
        await Promise.race([answered, new Promise((ok) => setTimeout(ok, 5000))])
        child.kill()
        assert.equal(seen.length, 1, 'the proxy forwarded the request')
        assert.equal(seen[0]['x-rany-client'], `rany-${p}/${VERSIONS[`rany-${p}`]}`)
      } finally { server.closeAllConnections(); server.close(); rmSync(home, { recursive: true, force: true }) }
    })
  }
})

// ── a bridge daemon, run for real: Identify carries client ─────────────────────────────────────────────────────
describe('a bridge daemon identifies to the gateway with its own name and version', () => {
  const frame = (v) => { const b = Buffer.from(JSON.stringify(v)); return Buffer.concat([Buffer.from(b.length < 126 ? [0x81, b.length] : [0x81, 126, b.length >> 8, b.length & 255]), b]) }
  const unmask = (buf) => {
    if (buf.length < 6) return null
    let len = buf[1] & 127, off = 2
    if (len === 126) { len = buf.readUInt16BE(2); off = 4 }
    const mask = buf.subarray(off, off + 4); off += 4
    const out = Buffer.alloc(len)
    for (let i = 0; i < len; i++) out[i] = buf[off + i] ^ mask[i % 4]
    return out.toString('utf8')
  }
  for (const p of ['gemini', 'kimi']) {
    it(`${p}-rany bridge`, async () => {
      let identify = null
      const server = createServer((req, res) => { req.resume(); req.on('end', () => res.end('{}')) })
      server.on('upgrade', (req, socket) => {
        const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
        socket.on('error', () => {})
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
        socket.write(frame({ op: 1, d: { heartbeatInterval: 30000 } }))
        socket.on('data', (b) => { try { const m = JSON.parse(unmask(b) ?? ''); if (m.op === 2) identify = m.d } catch { /* partial */ } })
      })
      await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
      const home = mkdtempSync(join(tmpdir(), 'rany-bridge-'))
      mkdirSync(join(home, '.rany-plugin'), { recursive: true })
      const port = server.address().port
      const child = spawn(process.execPath, [join(PLUGINS, `${p}-rany`, 'scripts', 'bridge.mjs'), '--daemon'], { cwd: home, stdio: 'ignore',
        env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^RANY_/.test(k))), HOME: home, USERPROFILE: home,
          RANY_PERSONA_TOKEN: 'rany_persona_test', RANY_API_URL: `http://127.0.0.1:${port}/api`, RANY_GATEWAY_URL: `ws://127.0.0.1:${port}/gateway` } })
      try {
        for (const end = Date.now() + 6000; !identify && Date.now() < end;) await new Promise((ok) => setTimeout(ok, 50))
        assert.ok(identify, 'the daemon identified')
        assert.deepEqual(identify.client, { name: `rany-${p}`, version: VERSIONS[`rany-${p}`] })
      } finally { child.kill(); server.closeAllConnections(); server.close(); try { rmSync(home, { recursive: true, force: true }) } catch { /* held */ } }
    })
  }
})

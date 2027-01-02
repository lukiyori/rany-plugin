#!/usr/bin/env node
// RANY MCP for Grok Build: a stdio MCP server that forwards every JSON-RPC message to RANY's remote MCP endpoint
// (POST <api>/mcp, stateless Streamable HTTP with plain JSON responses).
//
// Why a proxy instead of an http MCP server with an Authorization header: the token then lives in one file
// (~/.rany-plugin/grok.json, 0600) that every RANY piece on this machine reads, instead of in Grok's config.toml or
// an environment variable a plugin's MCP server may not see. The proxy reads it when it starts — RANY_GROK_TOKEN,
// ~/.rany-plugin/grok.json, then RANY_PERSONA_TOKEN — so the plugin's .mcp.json only names a script. Zero dependencies.

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { spawnSync } from 'node:child_process'

function fileConfig() {
  try { return JSON.parse(readFileSync(join(homedir(), '.rany-plugin', 'grok.json'), 'utf8')) } catch { return {} }
}

/** A stdio MCP server may be started with a trimmed environment (the MCP SDK passes only a safe subset
 *  by default), so an env var set with `setx` can be missing here even though the terminal has it. On
 *  Windows, read the user's persistent environment as a last resort. */
function userEnv(name) {
  if (process.platform !== 'win32') return ''
  try {
    const r = spawnSync('reg', ['query', 'HKCU\\Environment', '/v', name], { encoding: 'utf8', windowsHide: true, timeout: 3000 })
    const m = new RegExp(`${name}\\s+REG_\\w+\\s+(\\S+)`).exec(r.stdout ?? '')
    return m ? m[1] : ''
  } catch { return '' }
}

const file = fileConfig()
const apiUrl = (process.env.RANY_API_URL || file.apiUrl || 'https://www.rany.work/api').replace(/\/+$/, '')
const token = process.env.RANY_GROK_TOKEN || file.token || process.env.RANY_PERSONA_TOKEN
  || userEnv('RANY_GROK_TOKEN') || userEnv('RANY_PERSONA_TOKEN')

// ADR-148: name this plugin and its version on every request. The proxy runs from the plugin's scripts folder or
// from the stable copy in ~/.rany-plugin/grok, which keeps version.json beside it.
const here = dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const VERSION = (() => {
  for (const v of [join(here, 'version.json'), join(here, '..', 'version.json')]) {
    try { return JSON.parse(readFileSync(v, 'utf8')).version ?? null } catch { /* next */ }
  }
  return null
})()
const CLIENT = VERSION ? `rany-grok/${VERSION}` : null

const write = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
const fail = (id, message) => { if (id !== undefined && id !== null) write({ jsonrpc: '2.0', id, error: { code: -32000, message } }) }

async function forward(msg) {
  const isRequest = msg && typeof msg === 'object' && 'method' in msg && msg.id !== undefined && msg.id !== null
  if (!token) return fail(msg?.id, 'RANY: no Grok persona token. Run plugins/grok-rany/scripts/setup.mjs --token (RANY → persona settings → Grok Build).')
  let res
  try {
    res = await fetch(`${apiUrl}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${token}`,
        ...(CLIENT ? { 'x-rany-client': CLIENT } : {}),
        'mcp-protocol-version': '2025-06-18',
      },
      body: JSON.stringify(msg),
    })
  } catch (e) {
    return fail(msg?.id, `RANY: could not reach ${apiUrl} (${e?.message ?? e})`)
  }
  const text = await res.text()
  if (!isRequest) return // a notification: the server answers 202 with no body
  if (!res.ok) return fail(msg.id, `RANY: MCP request failed (HTTP ${res.status})${text ? `: ${text.slice(0, 300)}` : ''}`)
  // Plain JSON is what RANY sends; accept a single SSE `data:` frame too, in case a proxy upgrades it.
  const body = /^\s*[[{]/.test(text) ? text : (text.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).pop() ?? '')
  try { write(JSON.parse(body)) } catch { fail(msg.id, 'RANY: unreadable MCP response') }
}

let buffer = ''
let queue = Promise.resolve()
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let i
  while ((i = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, i).trim()
    buffer = buffer.slice(i + 1)
    if (!line) continue
    let msg
    try { msg = JSON.parse(line) } catch { continue }
    // In order: an MCP client expects `initialize` answered before it sends `notifications/initialized`.
    queue = queue.then(() => (Array.isArray(msg) ? Promise.all(msg.map(forward)) : forward(msg))).catch(() => {})
  }
})
process.stdin.on('end', () => { void queue.then(() => process.exit(0)) })

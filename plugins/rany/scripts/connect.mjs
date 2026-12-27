#!/usr/bin/env node
/**
 * RANY integrations (ADR-132): give RANY a service's key from the terminal — `/rany-connect fal`.
 *
 * The owner: "rany plugin'e fal.ai entegrasyonu istiyorum, key verince otomatik tüm kurulumu yapsın" (2026-12-27).
 * So the key is the whole setup: it goes to RANY once, RANY checks it with the service and keeps it encrypted, and
 * every agent of this persona's owner — in any runtime, on any machine — uses the service through RANY's own MCP.
 * Nothing is written into Claude's, Codex's or Gemini's config, and the key is not kept on this computer.
 *
 *   node connect.mjs fal          # asks for the key (not echoed), sends it, prints what it now allows
 *   node connect.mjs --list       # the services RANY can connect
 *
 * The key is read from the terminal or a pipe, never from argv (shell history, process lists). It only ADDS a key:
 * replacing one is done on RANY's settings page, so a token on this machine cannot swap the owner's key.
 */
import { existsSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const SERVICES = {
  fal: { name: 'fal.ai', keyUrl: 'https://fal.ai/dashboard/keys' },
  zernio: { name: 'Zernio', keyUrl: 'https://zernio.com/dashboard' },
  replicate: { name: 'Replicate', keyUrl: 'https://replicate.com/account/api-tokens' },
  elevenlabs: { name: 'ElevenLabs', keyUrl: 'https://elevenlabs.io/app/settings/api-keys' },
  brave: { name: 'Brave Search', keyUrl: 'https://api-dashboard.search.brave.com/app/keys' },
  perplexity: { name: 'Perplexity', keyUrl: 'https://www.perplexity.ai/account/api/keys' },
  firecrawl: { name: 'Firecrawl', keyUrl: 'https://www.firecrawl.dev/app/api-keys' },
  github: { name: 'GitHub', keyUrl: 'https://github.com/settings/personal-access-tokens/new' },
  linear: { name: 'Linear', keyUrl: 'https://linear.app/settings/account/security' },
  sentry: { name: 'Sentry', keyUrl: 'https://sentry.io/settings/account/api/auth-tokens/' },
}

export function config(env = process.env) {
  let file = {}
  const path = join(env.CLAUDE_PLUGIN_DATA || join(tmpdir(), 'rany-plugin'), 'rany.json')
  try { if (existsSync(path)) file = JSON.parse(readFileSync(path, 'utf8')) } catch { /* env only */ }
  const apiUrl = String(env.RANY_API_URL || file.apiUrl || 'https://www.rany.work/api').replace(/\/+$/, '')
  const token = String(env.RANY_PERSONA_TOKEN || file.token || '').trim().replace(/^['"]|['"]$/g, '').trim()
  return { apiUrl, token }
}

/** What the owner reads after a connect, from RANY's answer. Never echoes the key. */
export function describe(id, status, body) {
  const name = SERVICES[id]?.name ?? id
  if (status === 200) {
    const who = body?.accountLabel ? ` (${body.accountLabel})` : ''
    return `RANY: ${name} connected${who}, key ${body?.keyHint ?? '…'}. Your agents can use it now — `
      + `daily cap ${body?.dailyCap ?? '?'} calls; change who may use it at https://www.rany.work/app (Settings → Integrations).`
  }
  const code = body?.error ?? `http_${status}`
  switch (code) {
    case 'already_connected': return `RANY: ${name} is already connected. To replace its key, use Settings → Integrations on RANY.`
    case 'invalid_key': return `RANY: ${name} refused that key. Nothing was stored. Make one at ${SERVICES[id]?.keyUrl ?? 'the service'}.`
    case 'not_configured': return 'RANY: the server cannot store keys yet (no secret key configured). Nothing was stored.'
    case 'unknown_integration': return `RANY: no integration called "${id}". Try: ${Object.keys(SERVICES).join(', ')}.`
    case 'http_401': return 'RANY: the persona token was refused — check RANY_PERSONA_TOKEN.'
    default: return `RANY: ${name} was not connected (${code}). Nothing was stored.`
  }
}

function askSecret(prompt) {
  if (!process.stdin.isTTY) return Promise.resolve(readFileSync(0, 'utf8').split(/\r?\n/)[0].trim())
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    process.stdout.write(prompt)
    rl._writeToOutput = () => {} // nothing typed reaches the screen
    rl.question('', (answer) => { rl.close(); process.stdout.write('\n'); resolve(answer.trim()) })
  })
}

async function main(argv) {
  const id = argv[0]
  if (!id || id === '--list') {
    process.stdout.write('RANY integrations: ' + Object.entries(SERVICES).map(([k, s]) => `${k} (${s.name})`).join(', ')
      + '\nConnect one: /rany-connect <name>\n')
    return 0
  }
  if (!SERVICES[id]) { process.stdout.write(describe(id, 404, { error: 'unknown_integration' }) + '\n'); return 1 }
  const { apiUrl, token } = config()
  if (!token) { process.stdout.write(describe(id, 401, null) + '\n'); return 1 }
  const key = await askSecret(`${SERVICES[id].name} API key (it is not shown; make one at ${SERVICES[id].keyUrl}): `)
  if (!key) { process.stdout.write('RANY: nothing entered, nothing stored.\n'); return 1 }
  let res
  try {
    res = await fetch(`${apiUrl}/integrations/${id}/connect-from-agent`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
    })
  } catch (e) {
    process.stdout.write(`RANY: could not reach ${apiUrl} (${e.message}). Nothing was stored.\n`)
    return 1
  }
  const body = await res.json().catch(() => null)
  process.stdout.write(describe(id, res.status, body) + '\n')
  return res.ok ? 0 : 1
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((code) => process.exit(code))
}

#!/usr/bin/env node
// Set up RANY for Grok Build (ADR-054) — the parts a Grok plugin cannot do for itself.
//
// The plugin (hooks, skills, commands, MCP proxy) is installed with Grok's own commands:
//   grok plugin marketplace add lukiyori/rany-plugin      (or a local clone's path)
//   grok plugin install rany --trust
// but a plugin cannot allow a tool call, and RANY's wake needs one allowed without a prompt: the LISTENER, a
// background shell command the model starts, which ends (and so wakes the session) when RANY has work for it.
//
//   1. ~/.grok/config.toml: `[permission] allow = ["Bash(node "<~/.rany-plugin/grok/bridge.mjs>" --listen:*)"]` —
//      exactly that prefix, nothing else;
//   2. with --token, the Grok persona token in ~/.rany-plugin/grok.json (read by the bridge and the MCP proxy);
//   3. the scripts copied to ~/.rany-plugin/grok, the stable path the rule names (SessionStart refreshes it).
//
//   node plugins/grok-rany/scripts/setup.mjs [--token rany_persona_…] [--api https://…/api]
//   node plugins/grok-rany/scripts/setup.mjs --undo

import { readFileSync, writeFileSync, mkdirSync, chmodSync, copyFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

const here = dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const RANY_HOME = join(homedir(), '.rany-plugin')
const STABLE = join(RANY_HOME, 'grok')
const GROK_HOME = process.env.GROK_HOME || join(homedir(), '.grok')
const CONFIG = join(GROK_HOME, 'config.toml')
const FILES = ['bridge.mjs', 'mcp-proxy.mjs', 'repo-rules.mjs', 'redact.mjs', 'seat-knowledge.mjs', 'seat-store.mjs', 'json-store.mjs']

const argv = process.argv.slice(2)
const flag = (n) => argv.includes(n)
const value = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined }
const say = (s) => process.stdout.write(s + '\n')
const fwd = (p) => p.replace(/\\/g, '/')
const readText = (p) => { try { return readFileSync(p, 'utf8') } catch { return '' } }

/** The one rule: the listener command's exact prefix (TOML literal string, so the quotes inside need no escaping). */
const rule = `Bash(node "${fwd(join(STABLE, 'bridge.mjs'))}" --listen:*)`
const MARK = '# RANY listener (plugins/grok-rany/scripts/setup.mjs)'

/** Add `rule` to the `allow` array of the `[permission]` table, creating either when absent. Returns the new text,
 *  or null when the file has a shape this line-based edit should not touch (then the owner adds it by hand). */
export function withListenerRule(toml, ruleText) {
  const lit = `'${ruleText}'`
  if (toml.includes(lit)) return toml
  const lines = toml.split(/\r?\n/)
  const start = lines.findIndex((l) => /^\s*\[permission\]\s*(#.*)?$/.test(l))
  if (start < 0) {
    const sep = toml.length && !toml.endsWith('\n') ? '\n' : ''
    return `${toml}${sep}${toml.trim() ? '\n' : ''}[permission]\n${MARK}\nallow = [${lit}]\n`
  }
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) if (/^\s*\[/.test(lines[i])) { end = i; break }
  const at = lines.slice(start + 1, end).findIndex((l) => /^\s*allow\s*=/.test(l))
  if (at < 0) {
    lines.splice(start + 1, 0, MARK, `allow = [${lit}]`)
    return lines.join('\n')
  }
  const idx = start + 1 + at
  const one = /^(\s*allow\s*=\s*\[)(.*)\](\s*(#.*)?)$/.exec(lines[idx])
  if (!one) return null // a multi-line array: not ours to rewrite blind
  const inner = one[2].trim()
  lines[idx] = `${one[1]}${inner ? `${inner.replace(/,\s*$/, '')}, ` : ''}${lit}]${one[3] ?? ''}`
  return lines.join('\n')
}

export function withoutListenerRule(toml, ruleText) {
  const lit = `'${ruleText}'`
  return toml.split(/\r?\n/)
    .filter((l) => l.trim() !== MARK && l.trim() !== `allow = [${lit}]`)
    .map((l) => l.replace(`, ${lit}`, '').replace(`${lit}, `, ''))
    .join('\n')
}

const isMain = process.argv[1] && fwd(process.argv[1]).endsWith('/setup.mjs')
if (isMain) {
  if (flag('--undo')) {
    const cur = readText(CONFIG)
    if (cur) { writeFileSync(CONFIG, withoutListenerRule(cur, rule)); say(`removed the RANY listener rule from ${CONFIG}`) }
    say('The token and history stay. Remove the plugin with: grok plugin uninstall rany')
    process.exit(0)
  }

  if (Number(process.versions.node.split('.')[0]) < 22) {
    say(`RANY for Grok needs Node 22 or newer (this is ${process.version}).`)
    process.exit(1)
  }

  // The listener's stable path must exist before the rule names it.
  mkdirSync(STABLE, { recursive: true })
  for (const f of FILES) if (existsSync(join(here, f))) copyFileSync(join(here, f), join(STABLE, f))
  if (existsSync(join(here, '..', 'version.json'))) copyFileSync(join(here, '..', 'version.json'), join(STABLE, 'version.json'))

  const token = value('--token')
  const api = value('--api')
  if (token || api) {
    const path = join(RANY_HOME, 'grok.json')
    let current = {}
    try { current = JSON.parse(readText(path) || '{}') } catch { /* fresh */ }
    if (token) {
      if (!/^rany_persona_[A-Za-z0-9_-]{16,}$/.test(token)) { say('That does not look like a RANY persona token (rany_persona_…).'); process.exit(1) }
      current.token = token
    }
    if (api) current.apiUrl = api.replace(/\/+$/, '')
    mkdirSync(RANY_HOME, { recursive: true })
    writeFileSync(path, JSON.stringify(current, null, 2) + '\n')
    try { chmodSync(path, 0o600) } catch { /* Windows */ }
    say(`saved ${token ? 'the Grok token' : 'the API URL'} to ${path}`)
  }

  const cur = readText(CONFIG)
  const next = withListenerRule(cur, rule)
  if (next === null) {
    say(`${CONFIG} has a multi-line [permission] allow list, so it was not edited. Add this entry to it yourself:`)
    say(`  '${rule}'`)
  } else if (next !== cur) {
    mkdirSync(GROK_HOME, { recursive: true })
    if (cur) writeFileSync(`${CONFIG}.rany-backup`, cur)
    writeFileSync(CONFIG, next)
    say(`allowed the RANY listener in ${CONFIG}`)
  } else {
    say(`the RANY listener is already allowed in ${CONFIG}`)
  }

  say('')
  say('RANY for Grok is set up. If you have not yet, install the plugin itself:')
  say('  grok plugin marketplace add lukiyori/rany-plugin')
  say('  grok plugin install rany --trust')
  say('Then start grok in a repository (permission rules are read at session start): paste a work-room invite')
  say('link, or /rany-bind <boardId>. The first turn ends by starting the RANY listener in the background.')
}

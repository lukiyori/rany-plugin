// The shared seat files (~/.rany-plugin/bindings.json, seat-history.json, board-history.json) as every agent plugin on
// a machine must treat them. Byte-identical in gemini-rany, grok-rany, kimi-rany and zcode-rany
// (seat-store.test.mjs checks the copies match); the Claude and Codex plugins apply the same rules in their own code.
//
// Saving: a plugin loads a map, changes it — often after awaiting the network for seconds — and saves it. Written
// whole, that put back every entry another window had changed meanwhile, and a load that failed to parse came back
// `{}` and the save wiped every agent's seats. So a load remembers what it read, and a save applies only what THIS
// caller changed since, onto the file as it is NOW, under the file's lock, with an atomic rename (json-store.mjs). A
// file that exists but cannot be read is never written over.

import { readJson, updateJson } from './json-store.mjs'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const snapshots = new WeakMap()
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v)
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))

/** Load `doc[rootKey]` (an object; `{}` when missing or unreadable) and remember what was read. */
export function trackedLoad(file, rootKey) {
  const r = readJson(file, {})
  const value = isObj(r.value?.[rootKey]) ? r.value[rootKey] : {}
  snapshots.set(value, clone(value))
  return value
}

/** Apply the change from `before` to `after` onto `cur`, `depth` levels deep (1: top-level keys are replaced whole). */
export function applyChange(cur, before, after, depth) {
  const b = isObj(before) ? before : {}
  const a = isObj(after) ? after : {}
  for (const k of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (JSON.stringify(a[k]) === JSON.stringify(b[k])) continue
    if (a[k] === undefined) { delete cur[k]; continue }
    if (depth > 1 && isObj(a[k]) && (b[k] === undefined || isObj(b[k]))) {
      if (!isObj(cur[k])) cur[k] = {}
      applyChange(cur[k], b[k], a[k], depth - 1)
    } else cur[k] = clone(a[k])
  }
  return cur
}

/**
 * Save `value` (from trackedLoad, changed in place) into `doc[rootKey]` of `file`: only the caller's own changes, onto
 * the file as it is now. A value that did not come from trackedLoad only ADDS and replaces keys, never deletes.
 * Throws, writing nothing, when the file exists but cannot be read.
 */
export function trackedSave(file, rootKey, value, depth = 1) {
  const before = snapshots.get(value) ?? {}
  const ok = updateJson(file, {}, (doc) => {
    const next = isObj(doc) ? doc : {}
    if (!isObj(next[rootKey])) next[rootKey] = {}
    applyChange(next[rootKey], before, value, depth)
    return next
  })
  if (!ok) throw new Error(`${file} could not be read, so it was left as it is`)
  snapshots.set(value, clone(value))
}

/** A binding another agent's plugin holds (an object naming another runtime, or a Claude/Codex session). */
export function heldByOtherAgent(entry, agent) {
  if (!isObj(entry)) return false
  if (entry.agent) return entry.agent !== agent
  return Boolean(entry.sessionId || entry.threadId)
}

/** Did `sid` last work in this seat and never let it go (moved on, releasedAt)? */
export function resumedBy(h, sid) {
  const s = Array.isArray(h?.sessions) ? h.sessions[0] : null
  return Boolean(sid) && isObj(s) && String(s.id ?? '') === String(sid) && !s.releasedAt
}

const CLAUDE_SESSIONS = (home) => join(home, '.claude', 'plugins', 'data', 'rany-rany-plugins', 'sessions')
const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e?.code === 'EPERM' } }

/**
 * Is the window behind a checkout mate's binding open, so it may lead an everyone-message? Only a live window can:
 * a crashed one would take the message and nobody would answer. What cannot be told is given the benefit of the doubt
 * (a bare directory; a runtime whose state this machine does not keep; an older plugin that left no files).
 *   `ownLive(sessionId)` answers for this plugin's own sessions.
 */
export function mateLive(entry, { agent, sessionField, ownLive, home, ranyHome, now = Date.now() }) {
  if (!entry) return false
  if (!isObj(entry)) return true
  if (entry.agent === agent && entry[sessionField]) return ownLive(String(entry[sessionField]))
  if (entry.threadId) {
    // Codex: one file per open thread in ~/.rany-plugin/codex-sessions.
    const dir = join(ranyHome, 'codex-sessions')
    let names
    try { names = readdirSync(dir) } catch { return true }
    for (const n of names) {
      const row = readJson(join(dir, n), null).value
      if (row && String(row.threadId ?? '') === String(entry.threadId))
        return now - (Number(row.ts) || 0) < 20 * 60_000 || (Number(row.pid) > 0 && alive(Number(row.pid)))
    }
    return false
  }
  if (entry.sessionId && (entry.agent ?? 'claude') === 'claude') {
    const key = createHash('sha256').update(String(entry.sessionId)).digest('hex').slice(0, 16)
    const at = (ext) => join(CLAUDE_SESSIONS(home), key + ext)
    try { const owner = Number(JSON.parse(readFileSync(at('.owner'), 'utf8')).pid); if (owner) return alive(owner) } catch { /* not recorded */ }
    let known = false
    try { const pid = Number(readFileSync(at('.pid'), 'utf8').trim()); known = true; if (pid && alive(pid)) return true } catch { /* none */ }
    try { const age = now - statSync(at('.busy')).mtimeMs; known = true; if (age < 20 * 60_000) return true } catch { known = known || existsSync(at('.pid')) }
    return !known
  }
  return true
}

/** The checkout lead for an everyone-message: the lowest id among this seat (when its window is live) and live mates. */
export function leadOf(mySeat, liveMates, meLive = true) {
  const all = [...(meLive ? [mySeat] : []), ...liveMates]
  return all.sort((a, b) => (BigInt(a.agentId) < BigInt(b.agentId) ? -1 : BigInt(a.agentId) > BigInt(b.agentId) ? 1 : 0))[0] ?? null
}

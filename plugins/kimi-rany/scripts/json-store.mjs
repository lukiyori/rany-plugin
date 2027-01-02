// The plugin's shared state files (bindings.json, seat-history.json…) are read and written by every Claude window
// and the Codex bridge on the machine, often in the same second. Two ways that lost seats:
//  - a TORN read: a writer truncates the file, a reader parses half of it, gets an error, treats it as `{}` — and its
//    next write saves a file holding only its own entry, wiping every other window's seat;
//  - a LOST update: a reader loads the map, waits seconds on the network, writes its stale copy back over a seat
//    another window bound meanwhile.
// So: writes go to a temp file renamed over the real one (a reader sees the old file or the new one, never half);
// a read that fails to PARSE (as opposed to a file that is missing) is retried and then reported, so a caller that
// is about to write can refuse rather than wipe; and `update` re-reads immediately before it writes.
//
// Duplicated byte-for-byte in plugins/codex-rany/scripts/json-store.mjs (the plugins ship separately).

import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const sleep = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch { /* no wait */ } }

/**
 * Read a JSON file. `{ ok: true, value }`, `{ ok: true, value: fallback, missing: true }` when there is no file, or
 * `{ ok: false, value: fallback }` when it exists but will not parse after a few tries (a write in flight by an older
 * plugin that still writes in place, or real damage).
 */
export function readJson(file, fallback = {}, { tries = 4, waitMs = 15 } = {}) {
  for (let i = 0; i < tries; i++) {
    let raw
    try { raw = readFileSync(file, 'utf8') } catch (e) {
      if (e?.code === 'ENOENT') return { ok: true, value: fallback, missing: true }
      if (i === tries - 1) return { ok: false, value: fallback }
      sleep(waitMs); continue
    }
    try {
      const v = JSON.parse(raw)
      return { ok: true, value: v ?? fallback }
    } catch {
      if (i === tries - 1) return { ok: false, value: fallback }
      sleep(waitMs)
    }
  }
  return { ok: false, value: fallback }
}

/** Write JSON atomically: a sibling temp file, then a rename over the target. Throws on failure. */
export function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2))
  try {
    renameSync(tmp, file)
  } catch (e) {
    // Windows refuses a rename over a file another process has open for a moment: try again briefly.
    for (let i = 0; i < 25; i++) {
      sleep(10 + i * 2)
      try { renameSync(tmp, file); return } catch { /* again */ }
    }
    try { unlinkSync(tmp) } catch { /* gone */ }
    throw e
  }
}

/** A lock older than this belongs to a process that died holding it (a read-modify-write takes milliseconds). */
const LOCK_STALE_MS = 3000

/** Take `<file>.lock` (created exclusively), waiting up to `waitMs`; a stale one is broken. Returns a release. */
function lock(file, waitMs = 5000) {
  const lf = `${file}.lock`
  mkdirSync(dirname(file), { recursive: true })
  const until = Date.now() + waitMs
  for (;;) {
    try {
      const fd = openSync(lf, 'wx')
      try { writeFileSync(fd, String(process.pid)) } catch { /* the lock is the file, not its text */ }
      closeSync(fd)
      return () => { try { unlinkSync(lf) } catch { /* gone */ } }
    } catch (e) {
      // EPERM/EACCES/EBUSY: on Windows a lock file being deleted ("delete pending") refuses to be created for a moment —
      // that is contention too. Anything else (no exclusive create here at all): go on unlocked, as before.
      if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(e?.code)) return () => {}
      // A stale lock is broken by RENAMING it away first: of two waiters that both find it stale, only one rename
      // succeeds, so the other never deletes the fresh lock the first one has just taken.
      try {
        if (Date.now() - statSync(lf).mtimeMs > LOCK_STALE_MS) {
          const away = `${lf}.${process.pid}.${Math.random().toString(36).slice(2)}.stale`
          try { renameSync(lf, away); unlinkSync(away) } catch { /* another waiter broke it first */ }
          continue
        }
      } catch { continue }
      if (Date.now() > until) return () => {} // never block a hook for long: an unlocked write beats no write
      sleep(5 + Math.floor(Math.random() * 10))
    }
  }
}

/**
 * Read-modify-write under `<file>.lock`, with the read done NOW, right before the write: `fn(value)` changes the
 * value in place (or returns a new one). Two windows adding their seat at once both keep it. Refuses — returns false
 * and writes nothing — when the file exists but cannot be read, so a torn or damaged file is never replaced by one
 * that lost everyone else's entries. A throwing `fn` writes nothing.
 */
export function updateJson(file, fallback, fn) {
  const release = lock(file)
  try {
    // Windows briefly refuses to open a file that another process is renaming over (EPERM/EBUSY): under the lock
    // that is a READER's doing, over in milliseconds — wait for it rather than drop this write.
    const r = readJson(file, fallback, { tries: 12, waitMs: 20 })
    if (!r.ok) return false
    const next = fn(r.value) ?? r.value
    writeJsonAtomic(file, next)
    return true
  } finally { release() }
}

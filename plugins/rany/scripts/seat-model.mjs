// The model a seat's Claude Code session runs on (db/0575), so the seat's card in the room can show it.
//
// Claude Code writes every assistant turn to the session transcript with `message.model` — the model that
// actually answered, so a `/model` switch mid-session shows from the next turn. Only the tail is read: the
// newest assistant line is what counts, and a transcript can be tens of megabytes.

import { closeSync, openSync, readSync, statSync } from 'node:fs'

const TAIL_BYTES = 256 * 1024

/** The newest assistant model in transcript text (JSONL), or null. Skips Claude Code's own placeholder turns. */
export function lastModel(text) {
  const lines = String(text ?? '').split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    if (!line.includes('"assistant"') || !line.includes('"model"')) continue
    let o
    try { o = JSON.parse(line) } catch { continue } // the first line of a tail is usually cut
    const m = o?.type === 'assistant' ? o.message?.model : null
    if (typeof m === 'string' && m && !m.startsWith('<')) return m.slice(0, 80)
  }
  return null
}

/** The newest assistant model in the transcript file at `path`, or null. Never throws. */
export function transcriptModel(path) {
  let fd = null
  try {
    const size = statSync(path).size
    const len = Math.min(size, TAIL_BYTES)
    const buf = Buffer.alloc(len)
    fd = openSync(path, 'r')
    readSync(fd, buf, 0, len, size - len)
    return lastModel(buf.toString('utf8'))
  } catch {
    return null
  } finally {
    if (fd !== null) try { closeSync(fd) } catch { /* closed */ }
  }
}

/**
 * Moving a Claude conversation to another machine (/rany-move, ROOM-74).
 *
 * The owner (2026-12-26): "benim şu anda olduğum pc'deki claude folderdaki session'ı gidip bir vps'e taşımak
 * istiyorum". A Claude Code conversation is one JSONL under ~/.claude/projects/<dir slug>/<id>.jsonl (plus a
 * <id>/ folder for its subagents' transcripts), and the slug is the repository's ABSOLUTE path with every
 * non-alphanumeric character turned into a dash, so the same repository on a VPS lives under another folder and
 * `claude --resume <id>` there finds nothing. This packs the conversation (and the seats it was worked for) into
 * one file on the old machine, and unpacks it into the right folder on the new one, pointing the transcript's
 * working directory at the new checkout.
 *
 * Pure apart from the file reads/writes it is handed paths for, so it is tested on a temp directory. The bundle
 * is gzip'd JSON: no tar on Windows, no dependency. It holds the conversation as it is — everything that was
 * read or run in it — so it is private: it is written with owner-only permissions and is meant for scp, never
 * for a shared place.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'

export const BUNDLE_VERSION = 1
export const BUNDLE_EXT = '.ranymove'

/** Claude Code's project folder name for a working directory. */
export const projectSlug = (dir) => String(dir).replace(/[^A-Za-z0-9]/g, '-')

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A text file travels as text (gzip shrinks it ~10x; base64 first would cost most of that), anything else as base64. */
const TEXT = /\.(jsonl|json|md|txt)$/i
const entry = (path, buf) => (TEXT.test(path) ? { path, text: buf.toString('utf8') } : { path, data: buf.toString('base64') })

const slash = (p) => String(p).replace(/[\\/]+/g, '/').replace(/\/$/, '')

/** Every file under `dir`, as paths relative to it with forward slashes. */
function walk(dir, base = dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p, base))
    else out.push(relative(base, p).split(sep).join('/'))
  }
  return out
}

/**
 * Pack one conversation. `projectsDir` is ~/.claude/projects, `fromDir` the repository it was worked in,
 * `seats` the seat-history entries of that repository whose session list names it (so the new machine can take
 * the same seats back with /rany-rejoin). `memory` also carries the directory's memory/ folder.
 */
export function packSession({ projectsDir, fromDir, sessionId, seats = [], memory = false, now = new Date() }) {
  if (!SESSION_ID.test(String(sessionId ?? ''))) throw new Error(`not a session id: ${sessionId}`)
  const folder = join(projectsDir, projectSlug(fromDir))
  const transcript = join(folder, `${sessionId}.jsonl`)
  if (!existsSync(transcript)) throw new Error(`no conversation ${sessionId} under ${folder}`)
  const files = [entry(`${sessionId}.jsonl`, readFileSync(transcript))]
  const sub = join(folder, sessionId)
  if (existsSync(sub) && statSync(sub).isDirectory()) {
    for (const rel of walk(sub)) files.push(entry(`${sessionId}/${rel}`, readFileSync(join(sub, rel))))
  }
  const mem = join(folder, 'memory')
  if (memory && existsSync(mem) && statSync(mem).isDirectory()) {
    for (const rel of walk(mem)) files.push(entry(`memory/${rel}`, readFileSync(join(mem, rel))))
  }
  return {
    v: BUNDLE_VERSION, kind: 'rany-move', sessionId, fromDir: String(fromDir), createdAt: now.toISOString(),
    seats: seats.map((s) => ({
      agentId: String(s.agentId), channelId: s.channelId ? String(s.channelId) : null,
      guildId: s.guildId ? String(s.guildId) : null, name: s.name ?? null, roomName: s.roomName ?? null,
    })),
    files,
  }
}

export const encodeBundle = (bundle) => gzipSync(Buffer.from(JSON.stringify(bundle), 'utf8'))

export function decodeBundle(buf) {
  let b
  try { b = JSON.parse(gunzipSync(buf).toString('utf8')) } catch { throw new Error('not a /rany-move bundle') }
  if (b?.kind !== 'rany-move' || !SESSION_ID.test(String(b.sessionId ?? '')) || !Array.isArray(b.files)) {
    throw new Error('not a /rany-move bundle')
  }
  if (b.v > BUNDLE_VERSION) throw new Error(`bundle version ${b.v} is newer than this plugin understands — update it`)
  return b
}

/**
 * Point a transcript at the new checkout: every record's `cwd` that was the old repository (or a folder inside
 * it) becomes the same place under `toDir`. Only that field — what the conversation SAID is history and stays as
 * written. A line that is not JSON is kept byte for byte.
 */
export function rewriteCwd(jsonl, fromDir, toDir) {
  const from = slash(fromDir)
  const fromKey = from.toLowerCase()
  const to = slash(toDir)
  const native = String(toDir).includes('\\') ? (p) => p.replace(/\//g, '\\') : (p) => p
  let changed = 0
  const out = String(jsonl).split('\n').map((line) => {
    if (!line.trim()) return line
    let rec
    try { rec = JSON.parse(line) } catch { return line }
    if (!rec || typeof rec.cwd !== 'string') return line
    const cwd = slash(rec.cwd)
    const key = cwd.toLowerCase()
    if (key !== fromKey && !key.startsWith(fromKey + '/')) return line
    rec.cwd = native(to + cwd.slice(from.length))
    changed++
    return JSON.stringify(rec)
  })
  return { text: out.join('\n'), changed }
}

/** Refuse a path that would leave the project folder (a crafted bundle must not write elsewhere). */
function safeRel(p) {
  const s = String(p).replace(/\\/g, '/')
  if (!s || s.startsWith('/') || /^[A-Za-z]:/.test(s) || s.split('/').some((x) => x === '..' || x === '')) {
    throw new Error(`unsafe path in bundle: ${p}`)
  }
  return s
}

/**
 * Unpack into `projectsDir` for the repository at `toDir`. An existing conversation with the same id is never
 * overwritten unless `overwrite` — it may be one this machine is already writing. Memory files already present
 * are kept (this machine's own notes win). Returns where it went and how many records were re-pointed.
 */
export function unpackSession(bundle, { projectsDir, toDir, overwrite = false }) {
  const folder = join(projectsDir, projectSlug(toDir))
  const transcript = join(folder, `${bundle.sessionId}.jsonl`)
  if (existsSync(transcript) && !overwrite) {
    throw new Error(`conversation ${bundle.sessionId} already exists in ${folder} — pass --overwrite to replace it`)
  }
  let changed = 0
  let written = 0
  for (const f of bundle.files) {
    const rel = safeRel(f.path)
    const target = join(folder, ...rel.split('/'))
    if (rel.startsWith('memory/') && existsSync(target)) continue
    let data = typeof f.text === 'string' ? Buffer.from(f.text, 'utf8') : Buffer.from(String(f.data ?? ''), 'base64')
    if (rel.endsWith('.jsonl')) {
      const r = rewriteCwd(data.toString('utf8'), bundle.fromDir, toDir)
      data = Buffer.from(r.text, 'utf8')
      changed += r.changed
    }
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, data, { mode: 0o600 })
    written++
  }
  return { folder, transcript, written, changed }
}

/**
 * Which stored archive /rany-sync pull continues: the named session, else the newest Claude conversation of a
 * repository with this directory's name (the same repo checked out elsewhere), else the newest Claude one at all.
 * Newest by when it was last stored, since a re-push updates the same archive.
 */
export function pickArchive(archives, { sessionId, dir }) {
  const claude = (Array.isArray(archives) ? archives : []).filter((a) => a && (a.runtime ?? 'claude') === 'claude' && a.sessionId)
    .sort((a, b) => String(b.updatedAt ?? b.createdAt ?? '').localeCompare(String(a.updatedAt ?? a.createdAt ?? '')))
  if (sessionId) return claude.find((a) => a.sessionId === sessionId) ?? null
  const base = (p) => slash(p ?? '').split('/').pop().toLowerCase()
  return claude.find((a) => a.repo && base(a.repo) === base(dir)) ?? claude[0] ?? null
}

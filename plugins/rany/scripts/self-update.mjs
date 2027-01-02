/**
 * Which version of this plugin an open session runs, and fetching a newer one (ROOM-101; owner, 2027-01-02: "bu ajan kapa
 * ac isi nasil engelleriz").
 *
 * Claude Code installs updates next to each other, `plugins/cache/<marketplace>/<plugin>/<version>`, and names the
 * current one in `plugins/installed_plugins.json`. Only that folder is ever used, and only after it has proved that it
 * starts. Fetching is Claude Code's own `claude plugin update`, and only where the person has automatic updates on for
 * this marketplace; nothing is downloaded by this file.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { updateJson } from './json-store.mjs'

const HOUR = 3600_000
const stateFile = () => join(homedir(), '.rany-plugin', 'plugin-versions.json')
const read = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null } }
const same = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
const save = (change) => { try { updateJson(stateFile(), {}, change) } catch { /* unwritable: checked again next time */ } }

/** Where this copy sits in Claude Code's plugin cache, or null for a checkout or --plugin-dir, which stay as they are. */
export function place(own) {
  const plugin = dirname(own), market = dirname(plugin), cache = dirname(market)
  if (basename(cache) !== 'cache' || basename(dirname(cache)) !== 'plugins') return null
  return { plugins: dirname(cache), folder: plugin, market: basename(market), id: `${basename(plugin)}@${basename(market)}` }
}

/** The folder to run from: the installed version when it starts, else `own`. */
export function installedRoot(own, env = process.env) {
  const at = place(own)
  if (!at) return own
  const entries = read(join(at.plugins, 'installed_plugins.json'))?.plugins?.[at.id]
  if (!Array.isArray(entries)) return own
  const here = resolve(env.CLAUDE_PROJECT_DIR || process.cwd())
  const entry = entries.find((e) => e?.projectPath && same(resolve(e.projectPath), here)) ?? entries.find((e) => e?.scope === 'user')
  if (typeof entry?.installPath !== 'string') return own
  const root = resolve(entry.installPath)
  // Never anything but a sibling version, whatever the file says; and only one that knows this hand-over.
  if (same(root, resolve(own)) || !same(dirname(root), resolve(at.folder)) || !existsSync(join(root, 'scripts', 'run.mjs'))) return own
  return starts(root) ? root : own
}

/** Asked once per version: does it load at all? A version that failed, or crashed three times in an hour, rests for an hour. */
function starts(root) {
  const known = read(stateFile())?.[root]
  const recent = (known?.crashes ?? []).filter((t) => Date.now() - t < HOUR)
  if (recent.length >= 3) return false
  if (known?.ok) return true
  if (known && known.ok === false && Date.now() - known.at < HOUR) return false
  const r = spawnSync(process.execPath, [join(root, 'scripts', 'listen.mjs'), '--selfcheck'],
    { encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  if (r.error) return false // too slow just now says nothing about the version
  const ok = r.status === 0 && r.stdout.trim() === 'rany ok'
  save((all) => ({ ...all, [root]: { ok, at: Date.now() } }))
  return ok
}

export function noteCrash(root) {
  save((all) => ({ ...all, [root]: { ...all[root], crashes: [...(all[root]?.crashes ?? []), Date.now()].slice(-3) } }))
}

/** May this machine fetch a newer version by itself? The person's own switch for the marketplace decides. */
export function mayUpdate(at, env = process.env) {
  const off = ['DISABLE_UPDATES', 'DISABLE_AUTOUPDATER', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'].some((k) => env[k] && env[k] !== '0')
  if (off && env.FORCE_AUTOUPDATE_PLUGINS !== '1') return false
  const settings = read(join(dirname(at.plugins), 'settings.json'))?.extraKnownMarketplaces?.[at.market]?.autoUpdate
  return (settings ?? read(join(at.plugins, 'known_marketplaces.json'))?.[at.market]?.autoUpdate) === true
}

/** At most once an hour on this machine, in the background. Claude Code itself looks only when a session starts. */
export function updateInBackground(own, env = process.env) {
  const at = place(own)
  if (!at || !env.CLAUDE_CODE_EXECPATH || !mayUpdate(at, env)) return false
  let mine = false
  save((all) => {
    mine = !(Date.now() - (all.lookedAt ?? 0) < HOUR)
    return mine ? { ...all, lookedAt: Date.now() } : all
  })
  if (!mine) return false
  spawn(process.execPath, [join(own, 'scripts', 'run.mjs'), '--update'],
    { detached: true, stdio: 'ignore', windowsHide: true, env }).on('error', () => {}).unref()
  return true
}

/** The background process of the above. */
export function updateNow(own, env = process.env) {
  const at = place(own)
  if (!at || !env.CLAUDE_CODE_EXECPATH) return
  const claude = (...args) => spawnSync(env.CLAUDE_CODE_EXECPATH, ['plugin', ...args], { stdio: 'ignore', timeout: 120_000, windowsHide: true, env })
  if (claude('marketplace', 'update', at.market).status === 0) claude('update', at.id)
}

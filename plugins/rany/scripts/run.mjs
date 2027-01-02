#!/usr/bin/env node
/**
 * Every hook starts here: `node run.mjs <script> [args]` runs that script from the plugin version that is INSTALLED now,
 * which may be newer than the one this session was opened with (ROOM-101). Claude Code keeps an open session on the
 * folder it started from, so without this an update only reached terminals that were closed and opened again.
 *
 * A session keeps the run.mjs it was opened with for as long as it lives. Keep this file small, and what it expects of
 * another version (scripts/<name>, `listen.mjs --selfcheck`) stable.
 */
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { installedRoot, noteCrash, updateNow } from './self-update.mjs'

const own = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]+$/, '')
const [name, ...rest] = process.argv.slice(2)

if (name === '--update') {
  updateNow(own)
} else {
  const start = (root) => {
    const script = join(root, 'scripts', name)
    process.argv = [process.argv[0], script, ...rest]
    process.env.CLAUDE_PLUGIN_ROOT = root
    return import(pathToFileURL(script).href)
  }
  const root = installedRoot(own)
  if (root === own) await start(own)
  else {
    // 1 is how Node ends on an error nobody caught; the plugin's own exits are 0 and 2.
    process.on('exit', (code) => { if (code === 1 && name === 'listen.mjs') noteCrash(root) })
    try { await start(root) } catch (e) {
      // Only what fails before the script did anything may be started over from this session's own version.
      if (e?.code !== 'ERR_MODULE_NOT_FOUND') throw e
      noteCrash(root)
      await start(own)
    }
  }
}

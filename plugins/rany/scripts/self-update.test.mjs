// ROOM-101: an open session moves to an updated plugin at its next hook, and stays on its own version when the new one is
// broken. Each case builds a throwaway plugin cache and runs the real run.mjs as Claude Code would.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installedRoot, mayUpdate, place } from './self-update.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

function machine(t) {
  const root = mkdtempSync(join(tmpdir(), 'rany-update-'))
  t.after(() => { try { rmSync(root, { recursive: true, force: true }) } catch { /* Windows may hold a file a moment */ } })
  const home = join(root, 'home'), plugins = join(home, '.claude', 'plugins'), folder = join(plugins, 'cache', 'rany-plugins', 'rany')
  mkdirSync(join(home, '.rany-plugin'), { recursive: true })
  const m = {
    home, plugins,
    json: (file, value) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value)) },
    /** A version whose listen.mjs says which one ran; `listen` replaces what it does. */
    version(v, listen = '') {
      const scripts = join(folder, v, 'scripts')
      mkdirSync(scripts, { recursive: true })
      for (const f of ['run.mjs', 'self-update.mjs', 'json-store.mjs']) copyFileSync(join(HERE, f), join(scripts, f))
      writeFileSync(join(scripts, 'listen.mjs'), "if (process.argv.includes('--selfcheck')) { process.stdout.write('rany ok'); process.exit(0) }\n"
        + `${listen}\nimport { readFileSync } from 'node:fs'\n`
        + `process.stdout.write('${v} ' + process.argv.slice(2).join(' ') + ' ' + readFileSync(0, 'utf8') + ' ' + process.env.CLAUDE_PLUGIN_ROOT.endsWith('${v}'))\nprocess.exitCode = 2\n`)
      return join(folder, v)
    },
    install: (path, more = {}) => m.json(join(plugins, 'installed_plugins.json'),
      { version: 2, plugins: { 'rany@rany-plugins': [{ scope: 'user', installPath: path, ...more }] } }),
    run(own, env = {}) {
      const r = spawnSync(process.execPath, [join(own, 'scripts', 'run.mjs'), 'listen.mjs', '--prompt'],
        { input: 'hook', encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: root, CLAUDE_PLUGIN_ROOT: own, ...env } })
      return { code: r.status, out: r.stdout.trim() }
    },
    state: () => JSON.parse(readFileSync(join(home, '.rany-plugin', 'plugin-versions.json'), 'utf8')),
  }
  return m
}

test('the installed version runs, with the arguments, input and exit code of the hook', (t) => {
  const m = machine(t), old = m.version('1.0.0'), next = m.version('1.1.0')
  m.install(old)
  assert.deepEqual(m.run(old), { code: 2, out: '1.0.0 --prompt hook true' })
  m.install(next)
  assert.deepEqual(m.run(old), { code: 2, out: '1.1.0 --prompt hook true' })
  m.install(old) // taken back
  assert.equal(m.run(old).out, '1.0.0 --prompt hook true')
})

test('a version that does not start is not used, and is asked only once', (t) => {
  const m = machine(t), old = m.version('1.0.0'), broken = m.version('1.1.0', 'this is not javascript')
  m.install(broken)
  assert.equal(m.run(old).out, '1.0.0 --prompt hook true')
  const { at, ok } = m.state()[broken]
  assert.equal(ok, false)
  m.run(old)
  assert.equal(m.state()[broken].at, at)
})

test('a version that keeps crashing is left after three times', (t) => {
  const m = machine(t), old = m.version('1.0.0'), bad = m.version('1.1.0', "throw new Error('boom')")
  m.install(bad)
  for (let i = 0; i < 3; i++) assert.equal(m.run(old).code, 1)
  assert.equal(m.run(old).out, '1.0.0 --prompt hook true')
})

test('nothing outside this plugin\'s own folder is run, and a missing or older kind of version is not either', (t) => {
  const m = machine(t), old = m.version('1.0.0')
  const elsewhere = join(m.home, 'x', '9.9.9')
  mkdirSync(join(elsewhere, 'scripts'), { recursive: true })
  writeFileSync(join(elsewhere, 'scripts', 'run.mjs'), '')
  const before = m.version('0.9.0')
  rmSync(join(before, 'scripts', 'run.mjs'))
  for (const path of [elsewhere, before, join(dirname(old), '2.0.0'), 7]) {
    m.install(path)
    assert.equal(m.run(old).out, '1.0.0 --prompt hook true')
  }
  writeFileSync(join(m.plugins, 'installed_plugins.json'), '{"plugins":')
  assert.equal(m.run(old).out, '1.0.0 --prompt hook true')
})

test('a checkout or --plugin-dir stays what it is', () => {
  assert.equal(place(join(HERE, '..')), null)
  assert.equal(installedRoot(join(HERE, '..')), join(HERE, '..'))
})

test('a newer version is fetched only where automatic updates are on', (t) => {
  const m = machine(t), at = place(m.version('1.0.0')), known = join(m.plugins, 'known_marketplaces.json')
  assert.equal(at.id, 'rany@rany-plugins')
  assert.equal(mayUpdate(at, {}), false)
  m.json(known, { 'rany-plugins': { autoUpdate: true } })
  assert.equal(mayUpdate(at, {}), true)
  assert.equal(mayUpdate(at, { DISABLE_AUTOUPDATER: '1' }), false)
  assert.equal(mayUpdate(at, { DISABLE_AUTOUPDATER: '1', FORCE_AUTOUPDATE_PLUGINS: '1' }), true)
  m.json(join(m.home, '.claude', 'settings.json'), { extraKnownMarketplaces: { 'rany-plugins': { autoUpdate: false } } })
  assert.equal(mayUpdate(at, {}), false)
})

test('every hook starts through run.mjs, with a script that exists, and the real listener passes its check', () => {
  const hooks = Object.values(JSON.parse(readFileSync(join(HERE, '..', 'hooks', 'hooks.json'), 'utf8')).hooks).flat().flatMap((h) => h.hooks)
  for (const { command } of hooks) {
    const name = /^node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/run\.mjs" (\S+\.mjs)/.exec(command)?.[1]
    assert.ok(name && existsSync(join(HERE, name)), command)
  }
  assert.ok(readdirSync(HERE).includes('run.mjs'))
  const r = spawnSync(process.execPath, [join(HERE, 'listen.mjs'), '--selfcheck'], { encoding: 'utf8' })
  assert.deepEqual([r.status, r.stdout.trim()], [0, 'rany ok'])
})

// node --test plugins/rany/scripts/conductor-limit.test.mjs
//
// ROOM-76: a raised seat limit also counts for --join run from the shell, where CLAUDE_PLUGIN_DATA is not set.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const listen = fileURLToPath(new URL('./listen.mjs', import.meta.url))
const SID = 'conductor-limit-test'

/** What `--join` answers for a conductor that holds 6 seats; `limitIn` is the folder whose rany.json raises it. */
function joinSeventh(limitIn) {
  const home = mkdtempSync(join(tmpdir(), 'rany-conductor-limit-'))
  const write = (dir, name, value) => {
    mkdirSync(join(home, dir), { recursive: true })
    writeFileSync(join(home, dir, name), JSON.stringify(value))
  }
  write('.rany-plugin', 'conductor.json', { sessions: { [SID]: { since: 1, agents: {}, ledger: {} } } })
  write('.rany-plugin', 'bindings.json', { boards: Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) =>
    [String(n), { dir: home, agent: 'claude', sessionId: SID, ts: n, room: { channelId: String(n), name: `Seat ${n}` } }])) })
  if (limitIn) write(limitIn, 'rany.json', { seats: { conductorMax: 1000 } })
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CODE_SESSION_ID: SID, CLAUDE_PROJECT_DIR: home,
    RANY_PERSONA_TOKEN: 'test', RANY_API_URL: 'http://127.0.0.1:9/api' } // nothing listens there: a join can only fail
  delete env.CLAUDE_PLUGIN_DATA
  delete env.CLAUDE_CONFIG_DIR
  return spawnSync(process.execPath, [listen, '--join', '07be6a072de5cb8112f7a090'],
    { env, cwd: home, encoding: 'utf8', timeout: 20000 }).stdout
}

test('without a raised limit the seventh seat is refused', () => {
  assert.match(joinSeventh(null), /already holds 6 seats/)
})

for (const dir of ['.rany-plugin', '.claude/plugins/data/rany-rany-plugins'])
  test(`a limit raised in ~/${dir}/rany.json lets the seventh seat through to the server`, () => {
    assert.match(joinSeventh(dir), /could not join the work room/)
  })

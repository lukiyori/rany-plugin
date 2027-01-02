// node --test plugins/rany/scripts/join-guard.test.mjs
//
// ROOM-92: a terminal agent that calls the MCP join_room tool is told to take a seat its room can wake.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { joinRoomRefusal } from './join-guard.mjs'

const CODE = '07be6a072de5cb8112f7a090'
const plugins = fileURLToPath(new URL('../../', import.meta.url))
const TARGETS = [
  { script: 'rany/scripts/listen.mjs', hooks: 'rany/hooks/hooks.json', tool: 'mcp__plugin_rany_rany__join_room' },
  { script: 'codex-rany/scripts/bridge.mjs', hooks: 'codex-rany/hooks/hooks.json', tool: 'mcp__rany__join_room' },
]

test('a link or its bare code is refused with the command that takes a wakeable seat', () => {
  for (const code of [CODE, `https://www.rany.work/join-room/${CODE}`])
    assert.ok(joinRoomRefusal({ code }, 'node "x.mjs"').endsWith(`node "x.mjs" --join ${CODE}`))
  assert.match(joinRoomRefusal({ code: CODE, name: 'Nova' }, 'x'), /"Nova"\) with rename_agent/)
})

test('a call without a usable code is left to the server', () => {
  for (const input of [undefined, {}, { code: 'short' }, { code: `${CODE}; rm -rf x` }])
    assert.equal(joinRoomRefusal(input, 'x'), null)
})

test('both plugins carry the same guard', () => {
  const read = (p) => readFileSync(join(plugins, p, 'scripts/join-guard.mjs'), 'utf8').replaceAll('\r\n', '\n')
  assert.equal(read('rany'), read('codex-rany'))
})

for (const { script, hooks, tool } of TARGETS) {
  test(`${script} denies the call from its hook`, () => {
    const guard = JSON.parse(readFileSync(join(plugins, hooks), 'utf8')).hooks.PreToolUse
      .find((h) => h.hooks[0].command.endsWith('--join-guard'))
    assert.match(tool, new RegExp(`^(?:${guard.matcher})$`))
    assert.doesNotMatch('mcp__plugin_rany_rany__post_message', new RegExp(`^(?:${guard.matcher})$`))

    const home = mkdtempSync(join(tmpdir(), 'rany-join-guard-'))
    const run = (tool_input) => spawnSync(process.execPath, [join(plugins, script), '--join-guard'], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input }),
      env: { ...process.env, HOME: home, USERPROFILE: home, RANY_PERSONA_TOKEN: 'test' }, encoding: 'utf8', timeout: 9000,
    })
    const out = JSON.parse(run({ code: CODE }).stdout).hookSpecificOutput
    assert.equal(out.permissionDecision, 'deny')
    assert.match(out.permissionDecisionReason, new RegExp(`\\.mjs" --join ${CODE}$`))
    const quiet = run({})
    assert.equal(quiet.stdout, '')
    assert.equal(quiet.status, 0)
  })
}

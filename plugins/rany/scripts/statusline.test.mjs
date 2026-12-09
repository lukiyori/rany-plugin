// node --test plugins/rany/scripts/statusline.test.mjs
//
// The room-name status line (cyan "⬢ #room · seat" above auto-mode) was installed into settings.json with
// a per-version cached path; a plugin update deletes that version's folder, the command dies, and the line
// silently vanishes. These cover the pure logic that makes install update-proof and recoverable.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commandTarget, commandIsOurs, commandLive, nextChain } from './statusline.mjs'

test('commandTarget pulls the script path out of a quoted command', () => {
  assert.equal(
    commandTarget('node "C:\\Users\\o\\.claude\\plugins\\cache\\rany-plugins\\rany\\0.38.0\\scripts\\statusline.mjs"'),
    'C:\\Users\\o\\.claude\\plugins\\cache\\rany-plugins\\rany\\0.38.0\\scripts\\statusline.mjs')
  assert.equal(commandTarget('node /home/o/.rany-plugin/statusline.mjs'), '/home/o/.rany-plugin/statusline.mjs')
})

test('commandTarget is null for a foreign or empty command', () => {
  assert.equal(commandTarget('starship prompt'), null)
  assert.equal(commandTarget(undefined), null)
  assert.equal(commandTarget(''), null)
})

test('commandIsOurs recognises any RANY status-line command, foreign ones are not ours', () => {
  assert.equal(commandIsOurs('node "/x/statusline.mjs"'), true)
  assert.equal(commandIsOurs('node "/home/o/.rany-plugin/statusline.mjs"'), true)
  assert.equal(commandIsOurs('starship prompt'), false)
  assert.equal(commandIsOurs(undefined), false)
})

test('commandLive is false for a RANY command whose script no longer exists (the update bug)', () => {
  const dead = 'node "C:\\...\\rany\\0.38.0\\scripts\\statusline.mjs"'
  const live = 'node "C:\\...\\.rany-plugin\\statusline.mjs"'
  const exists = (p) => p.includes('.rany-plugin') // only the stable copy is present
  assert.equal(commandLive(dead, exists), false) // dead pin → caller treats the line as not wired → nags
  assert.equal(commandLive(live, exists), true)
  assert.equal(commandLive('starship', exists), false) // foreign is never "ours, live"
})

test('nextChain remembers a foreign command but never stores one of ours as its own chain', () => {
  // Fresh install over a foreign prompt: remember it so it still renders before our segment.
  assert.equal(nextChain(null, 'starship prompt'), 'starship prompt')
  // Repairing a stale RANY pin: keep whatever chain was already saved, do NOT capture the dead pin.
  assert.equal(nextChain('starship prompt', 'node "/old/0.38.0/statusline.mjs"'), 'starship prompt')
  assert.equal(nextChain(null, 'node "/old/0.38.0/statusline.mjs"'), null)
  // Nothing there before, nothing foreign now.
  assert.equal(nextChain(null, undefined), null)
})

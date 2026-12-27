import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describe, config, SERVICES } from './connect.mjs'

test('a connect reports the account and the key hint, never the key', () => {
  const line = describe('fal', 200, { accountLabel: 'my-team · $24.50', keyHint: '…34ef', dailyCap: 50 })
  assert.match(line, /fal\.ai connected \(my-team · \$24\.50\), key …34ef/)
  assert.match(line, /daily cap 50/)
})

test('a key that is already there is replaced on the settings page, not from the terminal', () => {
  assert.match(describe('zernio', 409, { error: 'already_connected' }), /already connected.*Settings → Integrations/)
})

test('a refused key stores nothing and says where to make one', () => {
  assert.match(describe('fal', 400, { error: 'invalid_key' }), /refused that key\. Nothing was stored\. Make one at https:\/\/fal\.ai/)
})

test('the token is read like the listener reads it, quotes stripped', () => {
  const c = config({ RANY_PERSONA_TOKEN: '"rany_persona_x"', RANY_API_URL: 'https://example.test/api/', CLAUDE_PLUGIN_DATA: '/nonexistent' })
  assert.equal(c.token, 'rany_persona_x')
  assert.equal(c.apiUrl, 'https://example.test/api')
})

test('every service the plugin offers has a place to make its key', () => {
  for (const s of Object.values(SERVICES)) assert.match(s.keyUrl, /^https:\/\//)
})

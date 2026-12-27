// node --test plugins/grok-rany/scripts/setup.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withListenerRule, withoutListenerRule } from './setup.mjs'

const RULE = 'Bash(node "/h/.rany-plugin/grok/bridge.mjs" --listen:*)'
const LIT = `'${RULE}'`

test('an empty config gets a [permission] table with only the listener', () => {
  const out = withListenerRule('', RULE)
  assert.match(out, /^\[permission\]\n# RANY listener .*\nallow = \['Bash\(node "\/h\/\.rany-plugin\/grok\/bridge\.mjs" --listen:\*\)'\]\n$/)
})

test('other tables are kept and the rule lands in [permission], not after them', () => {
  const toml = 'model = "grok-4"\n\n[permission]\nmode = "default"\n\n[mcp_servers.x]\ncommand = "y"\n'
  const out = withListenerRule(toml, RULE)
  assert.ok(out.indexOf(LIT) > out.indexOf('[permission]'))
  assert.ok(out.indexOf(LIT) < out.indexOf('[mcp_servers.x]'))
  assert.ok(out.includes('model = "grok-4"') && out.includes('command = "y"'))
})

test("an existing one-line allow list keeps the owner's rules and gains ours", () => {
  const out = withListenerRule('[permission]\nallow = ["Bash(cargo test *)"]\n', RULE)
  assert.ok(out.includes(`allow = ["Bash(cargo test *)", ${LIT}]`))
})

test('running it twice changes nothing', () => {
  const once = withListenerRule('[permission]\nallow = []\n', RULE)
  assert.equal(withListenerRule(once, RULE), once)
})

test('a multi-line allow array is not rewritten blind', () => {
  assert.equal(withListenerRule('[permission]\nallow = [\n  "Bash(ls)",\n]\n', RULE), null)
})

test('--undo takes out exactly what setup put in', () => {
  const base = '[permission]\nallow = ["Bash(cargo test *)"]\n'
  assert.equal(withoutListenerRule(withListenerRule(base, RULE), RULE), base)
  assert.ok(!withoutListenerRule(withListenerRule('', RULE), RULE).includes(LIT))
})

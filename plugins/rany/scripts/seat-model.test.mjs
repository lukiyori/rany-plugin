import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lastModel } from './seat-model.mjs'

const line = (o) => JSON.stringify(o)

test('lastModel takes the newest assistant turn', () => {
  const text = [
    line({ type: 'assistant', message: { model: 'claude-sonnet-5-5', content: [] } }),
    line({ type: 'user', message: { content: 'switch to "model": opus' } }),
    line({ type: 'assistant', message: { model: 'claude-opus-5-5', content: [] } }),
    '',
  ].join('\n')
  assert.equal(lastModel(text), 'claude-opus-5-5')
})

test('lastModel skips placeholder turns and a cut first line', () => {
  const text = [
    '{"type":"assistant","message":{"model":"claude-haiku',
    line({ type: 'assistant', message: { model: 'claude-fable-5-2' } }),
    line({ type: 'assistant', message: { model: '<synthetic>' } }),
  ].join('\n')
  assert.equal(lastModel(text), 'claude-fable-5-2')
})

test('lastModel is null with no assistant turn', () => {
  assert.equal(lastModel(line({ type: 'user', message: { content: 'hi' } })), null)
  assert.equal(lastModel(''), null)
})

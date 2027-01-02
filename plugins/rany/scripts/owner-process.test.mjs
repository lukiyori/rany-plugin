import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { claudeAncestor, windowOpen } from './owner-process.mjs'

const procs = (rows) => new Map(rows.map(([pid, ppid, name]) => [pid, { ppid, name }]))

describe('claudeAncestor: the Claude Code process a hook runs under', () => {
  it('hook → shell → claude.exe', () => assert.equal(claudeAncestor(procs([[10, 9, 'node.exe'], [9, 8, 'bash.exe'], [8, 1, 'claude.exe'], [1, 0, 'explorer.exe']]), 10), 8))
  it('unix names', () => assert.equal(claudeAncestor(procs([[10, 9, 'node'], [9, 8, 'sh'], [8, 1, '/usr/local/bin/claude']]), 10), 8))
  it('the outermost claude, when one runs inside another (a nested session)', () =>
    assert.equal(claudeAncestor(procs([[10, 9, 'node'], [9, 8, 'claude'], [8, 7, 'bash'], [7, 1, 'claude']]), 10), 7))
  it('no claude above → null', () => assert.equal(claudeAncestor(procs([[10, 9, 'node'], [9, 1, 'bash']]), 10), null))
  it('not fooled by a name that only contains claude', () => assert.equal(claudeAncestor(procs([[10, 9, 'node'], [9, 1, 'claude-helper.exe']]), 10), null))
  it('a cycle in a broken process table ends', () => assert.equal(claudeAncestor(procs([[10, 9, 'node'], [9, 10, 'bash']]), 10), null))
  it('an empty table (listing failed) → null', () => assert.equal(claudeAncestor(new Map(), 10), null))
})

describe('windowOpen: is a session window open, from its files', () => {
  const CASES = [
    ['owner running, nothing else', { owner: 5, ownerAlive: true }, true],
    ['owner running, last tool call 40 min ago (a long build)', { owner: 5, ownerAlive: true, busyAgeMs: 40 * 60_000 }, true],
    ['owner gone, tool call just now (crashed mid-turn)', { owner: 5, ownerAlive: false, busyAgeMs: 0 }, false],
    ['owner gone, listener pid alive (reused pid)', { owner: 5, ownerAlive: false, listenerAlive: true }, false],
    ['no owner, listener running', { listenerAlive: true }, true],
    ['no owner, tool call 5 min ago', { busyAgeMs: 5 * 60_000 }, true],
    ['no owner, tool call 21 min ago', { busyAgeMs: 21 * 60_000 }, false],
    ['nothing at all', {}, false],
  ]
  for (const [name, facts, open] of CASES) it(`${name} → ${open ? 'open' : 'closed'}`, () => assert.equal(windowOpen(facts), open))
  it('the busy window is configurable', () => assert.equal(windowOpen({ busyAgeMs: 5000 }, 1000), false))
})

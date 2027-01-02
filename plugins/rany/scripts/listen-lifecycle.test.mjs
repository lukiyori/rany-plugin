// A window's life around its seats, run against the real listener: the PostToolUse beat marks it busy, SessionEnd
// (--stop) lets go of exactly its own bindings and tells the room, and an invite the owner SENT from the web is taken
// by the right window only (ADR-135).

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeMachine, startRany, runListener, claudeSeat, codexSeat, history, reattachOk, norm, decided } from './listen-harness.mjs'
import { isConductor, normalizeState } from './seat-conductor.mjs'

const ME = 'sess-me'
const OTHER = 'sess-other'
const SEAT = '131526972860792852'
const NEW = '131600000000000009'
const CH = '131517087410552832'
const CH2 = '131500000000000002'

async function withMachine(fn, routes = {}) {
  const m = makeMachine()
  const rany = await startRany({ routes })
  try { await fn(m, rany, m.dir('game')) } finally { await rany.close(); m.cleanup() }
}
const conductorOf = (m, sid) => {
  try { return isConductor(normalizeState(JSON.parse(readFileSync(join(m.rany, 'conductor.json'), 'utf8'))), sid) } catch { return false }
}

describe('--beat (PostToolUse): a working window says it is alive', { concurrency: 4 }, () => {
  it('writes the busy stamp for this session', () => withMachine(async (m, rany, dir) => {
    m.bindings({ [SEAT]: claudeSeat(dir, ME, CH, 'a') })
    await runListener(m, rany, { dir, sid: ME, args: ['--beat'], stdin: { tool_name: 'Bash', tool_input: { command: 'ls' } } })
    assert.ok(existsSync(m.busyFile(ME)))
  }))
  it('a window with no seat is marked busy too (it may take one mid-turn)', () => withMachine(async (m, rany, dir) => {
    m.bindings({})
    await runListener(m, rany, { dir, sid: ME, args: ['--beat'], stdin: {} })
    assert.ok(existsSync(m.busyFile(ME)))
  }))
  it('no session id: nothing written', () => withMachine(async (m, rany, dir) => {
    await runListener(m, rany, { dir, sid: null, args: ['--beat'], stdin: {} })
    assert.equal(existsSync(m.busyFile('undefined')), false)
  }))
  it('the activity line goes only to this session\'s seats', () => withMachine(async (m, rany, dir) => {
    m.bindings({ [SEAT]: claudeSeat(dir, ME, CH, 'a'), [NEW]: claudeSeat(dir, OTHER, CH2, 'b'), '777': codexSeat(dir, 't', CH2, 'c'), '778': dir })
    await runListener(m, rany, { dir, sid: ME, args: ['--beat'], stdin: { tool_name: 'Bash', tool_input: { command: 'ls' } } })
    const seats = [...new Set(rany.calls.filter((c) => /\/activity$/.test(c.path)).map((c) => c.path.split('/')[4]))]
    assert.deepEqual(seats, [SEAT])
  }))
})

describe('--stop (SessionEnd): let go of this window\'s seats, and only those', { concurrency: 4 }, () => {
  it('drops its own bindings, keeps every other one', () => withMachine(async (m, rany, dir) => {
    const keep = { [NEW]: claudeSeat(dir, OTHER, CH2, 'b'), '777': codexSeat(dir, 't', CH2, 'c'), '778': dir,
      '900': { dir, agent: 'claude', sessionId: OTHER, boardName: 'x' } }
    m.bindings({ [SEAT]: claudeSeat(dir, ME, CH, 'a'), '901': { dir, agent: 'claude', sessionId: ME, boardName: 'y' }, ...keep })
    await runListener(m, rany, { dir, sid: ME, args: ['--stop'], stdin: {} })
    assert.deepEqual(m.readBindings(), keep)
  }))
  it('marks the seat\'s conversation closed (resumable at once) and clears the busy stamp', () => withMachine(async (m, rany, dir) => {
    m.bindings({ [SEAT]: claudeSeat(dir, ME, CH, 'a') })
    m.seatHistory({ [norm(dir)]: { [SEAT]: history('claude', CH, 'a', { sessions: [{ id: ME, seen: new Date().toISOString() }] }) } })
    m.busySession(ME, 0)
    m.ownerSession(ME)
    await runListener(m, rany, { dir, sid: ME, args: ['--stop'], stdin: {} })
    assert.equal(existsSync(m.ownerFile(ME)), false, 'the owner record goes with the window')
    const s = m.readSeatHistory()[norm(dir)][SEAT].sessions[0]
    assert.ok(s.closedAt); assert.equal(s.seen, undefined)
    assert.equal(existsSync(m.busyFile(ME)), false)
  }))
  it('tells the room the conversation closed, for its own seats only', () => withMachine(async (m, rany, dir) => {
    m.bindings({ [SEAT]: claudeSeat(dir, ME, CH, 'a'), [NEW]: claudeSeat(dir, OTHER, CH2, 'b') })
    await runListener(m, rany, { dir, sid: ME, args: ['--stop'], stdin: {} })
    const closed = rany.calls.filter((c) => /\/session$/.test(c.path))
    assert.deepEqual(closed.map((c) => c.path.split('/')[4]), [SEAT])
    assert.equal(closed[0].body.open, false)
  }))
  it('withdraws its board claims (closing)', () => withMachine(async (m, rany, dir) => {
    m.bindings({ [SEAT]: claudeSeat(dir, ME, CH, 'a') })
    await runListener(m, rany, { dir, sid: ME, args: ['--stop'], stdin: {} })
    const b = rany.calls.filter((c) => c.path === '/personas/@self/boards').at(-1)
    assert.ok(b, 'boards declared'); assert.deepEqual(b.body.boardIds ?? b.body.boards ?? [], [])
  }))
  it('a torn bindings.json is left alone', () => withMachine(async (m, rany, dir) => {
    const { writeFileSync } = await import('node:fs')
    const torn = '{"boards":{"' + SEAT + '":{"sessionId":"' + ME + '"'
    writeFileSync(join(m.rany, 'bindings.json'), torn)
    await runListener(m, rany, { dir, sid: ME, args: ['--stop'], stdin: {} })
    assert.equal(readFileSync(join(m.rany, 'bindings.json'), 'utf8'), torn)
  }))
  it('no session id: drops nothing', () => withMachine(async (m, rany, dir) => {
    const all = { [SEAT]: claudeSeat(dir, ME, CH, 'a'), '778': dir }
    m.bindings(all)
    await runListener(m, rany, { dir, sid: null, args: ['--stop'], stdin: {} })
    assert.deepEqual(m.readBindings(), all)
  }))
})

describe('PERSONA_ROOM_INVITE: an invite the owner sent to a seat', { concurrency: 6 }, () => {
  const invite = (from = SEAT, code = 'AbCdEfGh1234') => ['PERSONA_ROOM_INVITE', { fromAgentId: from, fromName: 'wise guy', code, channelId: CH2 }]
  const routes = {
    '/personas/@self/rooms/join': () => ({ agentId: NEW, channelId: CH2, guildId: '1', name: 'wise guy', roomName: 'second' }),
    '/personas/@self/rooms/([0-9]+)/reattach': ({ path }) => reattachOk(path.split('/')[4], CH, 'wise guy'),
  }
  const joined = (rany) => rany.calls.some((c) => c.path === '/personas/@self/rooms/join')
  const run = (m, rany, dir, ev = invite()) => { m.reminded(ME, dir); return runListener(m, rany, { dir, sid: ME, events: [ev], settleOn: decided('PERSONA_ROOM_INVITE') }) }

  it('the window holding that seat joins and becomes a conductor', () => withMachine(async (m, rany, dir) => {
    m.bindings({ [SEAT]: claudeSeat(dir, ME, CH, 'wise guy') })
    const r = await run(m, rany, dir)
    assert.equal(r.code, 2, r.log); assert.ok(joined(rany))
    assert.equal(m.readBindings()[NEW]?.sessionId, ME); assert.equal(m.readBindings()[SEAT]?.sessionId, ME, 'keeps the first room')
    assert.equal(conductorOf(m, ME), true)
  }, routes))
  it('a free window in the seat\'s repo takes the orphaned seat back, then joins', () => withMachine(async (m, rany, dir) => {
    m.bindings({})
    m.seatHistory({ [norm(dir)]: { [SEAT]: history('claude', CH, 'wise guy', { sessions: [{ id: 'closed-sess' }] }) } })
    const r = await run(m, rany, dir)
    assert.equal(r.code, 2, r.log)
    assert.ok(rany.calls.some((c) => c.path.endsWith(`/${SEAT}/reattach`))); assert.ok(joined(rany))
  }, routes))
  it('a window busy with ANOTHER room\'s seat does not pile the orphan on', () => withMachine(async (m, rany, dir) => {
    m.bindings({ '555': claudeSeat(dir, ME, '123', 'mine') })
    m.seatHistory({ [norm(dir)]: { [SEAT]: history('claude', CH, 'wise guy', { sessions: [{ id: 'closed-sess' }] }) } })
    const r = await run(m, rany, dir)
    assert.notEqual(r.code, 2, r.out.slice(0, 300)); assert.equal(joined(rany), false)
    assert.equal(conductorOf(m, ME), false)
  }, routes))
  it('the orphan is another open window\'s: left to it', () => withMachine(async (m, rany, dir) => {
    m.bindings({ [SEAT]: claudeSeat(dir, OTHER, CH, 'wise guy') })
    m.liveSession(OTHER)
    m.seatHistory({ [norm(dir)]: { [SEAT]: history('claude', CH, 'wise guy', { sessions: [{ id: OTHER }] }) } })
    const r = await run(m, rany, dir)
    assert.notEqual(r.code, 2); assert.equal(joined(rany), false)
  }, routes))
  it('a Codex seat\'s invite is never taken by a Claude window', () => withMachine(async (m, rany, dir) => {
    m.bindings({})
    m.seatHistory({ [norm(dir)]: { [SEAT]: history('codex', CH, 'wise guy', { sessions: [{ id: 't' }] }) } })
    const r = await run(m, rany, dir)
    assert.notEqual(r.code, 2); assert.equal(joined(rany), false)
  }, routes))
  it('a Codex seat bound as a bare directory: not this window\'s', () => withMachine(async (m, rany, dir) => {
    m.bindings({ [SEAT]: dir })
    const r = await run(m, rany, dir)
    assert.notEqual(r.code, 2); assert.equal(joined(rany), false)
  }, routes))
  for (const [name, ev] of [['a non-numeric seat id', invite('abc')], ['a too-short code', invite(SEAT, 'x1')], ['a code with symbols', invite(SEAT, 'abc$%^&*1234')]]) {
    it(`malformed (${name}) is ignored`, () => withMachine(async (m, rany, dir) => {
      m.bindings({ [SEAT]: claudeSeat(dir, ME, CH, 'wise guy') })
      const r = await run(m, rany, dir, ev)
      assert.notEqual(r.code, 2); assert.equal(joined(rany), false)
    }, routes))
  }
  it('the join fails: the window does not stay a conductor', () => withMachine(async (m, rany, dir) => {
    m.bindings({ [SEAT]: claudeSeat(dir, ME, CH, 'wise guy') })
    await run(m, rany, dir)
    assert.equal(conductorOf(m, ME), false)
  }, { '/personas/@self/rooms/join': { __status: 410, body: { error: 'invite_used' } } }))
})

describe('PERSONA_ROOM_INVITE: a failed join never leaves a conductor behind', { concurrency: 2 }, () => {
  const invite = ['PERSONA_ROOM_INVITE', { fromAgentId: SEAT, fromName: 'wise guy', code: 'AbCdEfGh1234', channelId: CH2 }]
  it('orphan taken back, then the join is refused → one seat, not a conductor', () => withMachine(async (m, rany, dir) => {
    m.bindings({})
    m.seatHistory({ [norm(dir)]: { [SEAT]: history('claude', CH, 'wise guy', { sessions: [{ id: 'closed-sess' }] }) } })
    m.reminded(ME, dir)
    await runListener(m, rany, { dir, sid: ME, events: [invite], settleOn: decided('PERSONA_ROOM_INVITE') })
    assert.equal(m.readBindings()[SEAT]?.sessionId, ME, 'the orphan came back')
    assert.equal(conductorOf(m, ME), false)
  }, {
    '/personas/@self/rooms/join': { __status: 410, body: { error: 'invite_used' } },
    '/personas/@self/rooms/([0-9]+)/reattach': ({ path }) => reattachOk(path.split('/')[4], CH, 'wise guy'),
  }))
})

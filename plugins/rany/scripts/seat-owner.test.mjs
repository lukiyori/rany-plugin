// The ownership and resume rules of seat-owner.mjs, case by case. listen-routing.test.mjs and
// listen-resume.test.mjs run the same rules through the real listener; this file pins every branch cheaply.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  bindingOwned, seatOfAnotherAgent, newestSession, resumedBy, seatResumeOrder, resumeTakeSet, markReleased, checkoutLead,
} from './seat-owner.mjs'

const norm = (p) => p.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()
const samePath = (a, b) => norm(a) === norm(b)
const DIR = 'E:\\Works\\game'

describe('bindingOwned: who a bindings.json value belongs to', () => {
  const ctx = (over = {}) => ({ sessionId: 'me', projectDir: DIR, samePath, activeSessionId: null, ...over })
  const CASES = [
    // [name, entry, ctx overrides, owned]
    ['nothing bound', undefined, {}, false],
    ['null', null, {}, false],
    ['a number (damaged file)', 42, {}, false],
    ['an array (damaged file)', [DIR], {}, false],
    ['my Claude object', { dir: DIR, agent: 'claude', sessionId: 'me' }, {}, true],
    ['my object, no agent field (older writer)', { dir: DIR, sessionId: 'me' }, {}, true],
    ['my object in another directory (session-scoped: still mine)', { dir: 'E:\\other', agent: 'claude', sessionId: 'me' }, {}, true],
    ['another session\'s object', { dir: DIR, agent: 'claude', sessionId: 'other' }, {}, false],
    ['a Codex object', { dir: DIR, agent: 'codex', threadId: 't' }, {}, false],
    ['a Codex object that carries my session id', { dir: DIR, agent: 'codex', sessionId: 'me' }, {}, false],
    ['a Gemini object', { dir: DIR, agent: 'gemini', sessionId: 'me' }, {}, false],
    ['an object with no session id', { dir: DIR, agent: 'claude' }, {}, false],
    ['an object, and I have no session id', { dir: DIR, agent: 'claude', sessionId: 'me' }, { sessionId: null }, false],
    ['a numeric session id equal as text', { dir: DIR, agent: 'claude', sessionId: 123 }, { sessionId: '123' }, true],
    ['SEAT bare dir, I have a session id (the Codex-seat bug)', DIR, { kind: 'seat' }, false],
    ['SEAT bare dir, other case, I have a session id', DIR.toUpperCase(), { kind: 'seat' }, false],
    ['SEAT bare dir, no session id, same dir', DIR, { kind: 'seat', sessionId: null }, true],
    ['SEAT bare dir, no session id, other dir', 'E:\\x', { kind: 'seat', sessionId: null }, false],
    ['BOARD bare dir (older plugin), this window, no active mark', DIR, {}, true],
    ['BOARD bare dir, this window holds the active mark', DIR, { activeSessionId: 'me' }, true],
    ['BOARD bare dir, another window holds the active mark', DIR, { activeSessionId: 'x' }, false],
    ['BOARD bare dir, other directory', 'E:\\Works\\other', {}, false],
    ['bare dir, no session id, same dir', DIR, { sessionId: null }, true],
    ['bare dir, no session id, other case + slashes', 'e:/works/GAME/', { sessionId: null }, true],
    ['bare dir, no session id, other dir', 'E:\\Works\\other', { sessionId: null }, false],
    ['bare dir, no session id, a window is the active one', DIR, { sessionId: null, activeSessionId: 'x' }, false],
    ['bare dir, no session id, parent directory', 'E:\\Works', { sessionId: null }, false],
    ['bare dir, no session id, subdirectory', 'E:\\Works\\game\\sub', { sessionId: null }, false],
    ['empty string', '', { sessionId: null }, false],
  ]
  for (const [name, entry, over, owned] of CASES)
    it(`${name} → ${owned ? 'owned' : 'not owned'}`, () => assert.equal(bindingOwned(entry, ctx(over)), owned))
})

describe('seatOfAnotherAgent: seat-history names the runtime', () => {
  const repos = { 'e:/a': { 1: { agent: 'codex' }, 2: { agent: 'claude' }, 3: {} }, 'e:/b': { 4: { agent: 'gemini' } }, 'e:/c': null }
  for (const [id, want] of [['1', true], ['2', false], ['3', false], ['4', true], ['5', false], ['', false], [null, false], [1, true]])
    it(`seat ${id} → ${want}`, () => assert.equal(seatOfAnotherAgent(id, repos), want))
  it('no history at all', () => assert.equal(seatOfAnotherAgent('1', null), false))
  it('history that is not an object', () => assert.equal(seatOfAnotherAgent('1', 'x'), false))
})

describe('resumedBy: the seat this conversation last held and never let go of', () => {
  const CASES = [
    ['newest session is mine', { sessions: [{ id: 's' }] }, 's', true],
    ['mine but released', { sessions: [{ id: 's', releasedAt: 'x' }] }, 's', false],
    ['mine, closed (a closed window resumes)', { sessions: [{ id: 's', closedAt: 'x' }] }, 's', true],
    ['an older session is mine', { sessions: [{ id: 'o' }, { id: 's' }] }, 's', false],
    ['no sessions', { sessions: [] }, 's', false],
    ['sessions not an array', { sessions: 'x' }, 's', false],
    ['a null first session', { sessions: [null] }, 's', false],
    ['no session id (blank window)', { sessions: [{ id: 's' }] }, null, false],
    ['no entry', undefined, 's', false],
  ]
  for (const [name, h, sid, want] of CASES) it(`${name} → ${want}`, () => assert.equal(resumedBy(h, sid), want))
  it('newestSession of junk is null', () => { assert.equal(newestSession(null), null); assert.equal(newestSession({ sessions: [1] }), null) })
})

describe('seatResumeOrder: which remembered seat comes back first', () => {
  const sid = 'cde063b7'
  it('the one it was last working in, not the last joined (the "--resume sat in another room" report)', () => {
    const seats = [
      ['roomA', { lastJoined: '2027-01-02T14:30:00Z', sessions: [{ id: sid, ts: '2027-01-02T10:00:00Z', closedAt: '2027-01-02T11:00:00Z' }] }],
      ['roomB', { lastJoined: '2027-01-02T12:00:00Z', sessions: [{ id: sid, ts: '2027-01-02T11:05:00Z', seen: '2027-01-02T14:20:00Z' }] }],
      ['other', { lastJoined: '2027-01-02T14:40:00Z', sessions: [{ id: 'another' }] }],
    ]
    assert.deepEqual(seatResumeOrder(seats, sid).map(([id]) => id), ['roomB', 'roomA', 'other'])
  })
  it('seen beats closedAt beats ts', () => {
    const seats = [
      ['ts-only', { sessions: [{ id: sid, ts: '2027-01-02T13:00:00Z' }] }],
      ['closed', { sessions: [{ id: sid, ts: '2027-01-01T00:00:00Z', closedAt: '2027-01-02T12:00:00Z' }] }],
      ['seen', { sessions: [{ id: sid, ts: '2027-01-01T00:00:00Z', seen: '2027-01-02T14:00:00Z' }] }],
    ]
    assert.deepEqual(seatResumeOrder(seats, sid).map(([id]) => id), ['seen', 'ts-only', 'closed'])
  })
  it('a released seat goes after every seat it still resumes', () => {
    const seats = [
      ['released', { sessions: [{ id: sid, seen: '2027-01-02T15:00:00Z', releasedAt: '2027-01-02T15:01:00Z' }] }],
      ['held', { sessions: [{ id: sid, seen: '2027-01-02T10:00:00Z' }] }],
    ]
    assert.deepEqual(seatResumeOrder(seats, sid).map(([id]) => id), ['held', 'released'])
  })
  it('a blank session orders seats by join', () => {
    assert.deepEqual(seatResumeOrder([['a', { lastJoined: '2027-01-01' }], ['b', { lastJoined: '2027-01-02' }]], null).map(([id]) => id), ['b', 'a'])
  })
  it('does not reorder the caller\'s array', () => {
    const seats = [['a', { lastJoined: '1' }], ['b', { lastJoined: '2' }]]
    seatResumeOrder(seats, null)
    assert.deepEqual(seats.map(([id]) => id), ['a', 'b'])
  })
  it('junk entries do not throw', () => {
    assert.doesNotThrow(() => seatResumeOrder([['a', null], ['b', { sessions: null }], ['c', {}]], sid))
  })
})

describe('resumeTakeSet: what a resumed conversation takes back by itself', () => {
  const sid = 's'
  const seats = [
    ['older', { sessions: [{ id: sid, seen: '2027-01-02T10:00:00Z' }] }],
    ['newer', { sessions: [{ id: sid, seen: '2027-01-02T12:00:00Z' }] }],
    ['released', { sessions: [{ id: sid, seen: '2027-01-02T13:00:00Z', releasedAt: 'x' }] }],
    ['someone-else', { sessions: [{ id: 'x' }] }],
  ]
  const ids = (r) => r.map(([id]) => id)
  it('one seat: the newest it held, never the released one', () => assert.deepEqual(ids(resumeTakeSet(seats, sid)), ['newer']))
  it('none while it already holds a seat', () => assert.deepEqual(resumeTakeSet(seats, sid, { holding: true }), []))
  it('a conductor takes every seat it resumes, newest first', () => assert.deepEqual(ids(resumeTakeSet(seats, sid, { conducting: true })), ['newer', 'older']))
  it('a seat another open window holds is skipped, the next one taken', () =>
    assert.deepEqual(ids(resumeTakeSet(seats, sid, { heldElsewhere: (id) => id === 'newer' })), ['older']))
  it('a seat already bound here is not taken again', () => assert.deepEqual(ids(resumeTakeSet(seats, sid, { mine: new Set(['newer']) })), ['older']))
  it('a blank session takes nothing', () => assert.deepEqual(resumeTakeSet(seats, null), []))
  it('nothing resumable → nothing', () => assert.deepEqual(resumeTakeSet([['a', { sessions: [{ id: 'x' }] }]], sid), []))
})

describe('markReleased', () => {
  it('marks only this session\'s newest record, once', () => {
    const h = { a: { sessions: [{ id: 's' }] }, b: { sessions: [{ id: 'x' }, { id: 's' }] } }
    assert.equal(markReleased(h, ['a', 'b', 'missing'], 's', 'T'), true)
    assert.equal(h.a.sessions[0].releasedAt, 'T')
    assert.equal(h.b.sessions[1].releasedAt, undefined)
    assert.equal(markReleased(h, ['a'], 's', 'T2'), false, 'already released: unchanged')
    assert.equal(h.a.sessions[0].releasedAt, 'T')
  })
  it('no history for the repo is a no-op', () => assert.equal(markReleased(undefined, ['a'], 's'), false))
  it('no session id is a no-op', () => assert.equal(markReleased({ a: { sessions: [{ id: 's' }] } }, ['a'], null), false))
})

describe('checkoutLead: who answers an everyone-message in a shared checkout', () => {
  const me = { agentId: '200' }
  const a = { agentId: '100' }
  const b = { agentId: '300' }
  it('the lowest live id leads', () => assert.equal(checkoutLead(me, [a, b]).lead.agentId, '100'))
  it('I lead when the lower mate is dead', () => {
    const r = checkoutLead(me, [a, b], { isLive: (id) => id !== '100' })
    assert.equal(r.lead.agentId, '200'); assert.equal(r.takeAs, me); assert.deepEqual(r.liveMates, [b])
  })
  it('I lead with no mates', () => assert.equal(checkoutLead(me, []).takeAs, me))
  it('a mate leads: this window does not take it', () => assert.equal(checkoutLead(me, [a]).takeAs, null))
  it('a conductor whose own other seat is the lead answers as that seat', () => {
    const r = checkoutLead(me, [a], { mine: [me, a] })
    assert.equal(r.takeAs, a)
  })
  it('compares ids as numbers, not text (snowflakes of different length)', () => {
    assert.equal(checkoutLead({ agentId: '99' }, [{ agentId: '100' }]).lead.agentId, '99')
  })
  it('every mate dead → I lead, no live mates', () => assert.deepEqual(checkoutLead(me, [a, b], { isLive: () => false }).liveMates, []))
})

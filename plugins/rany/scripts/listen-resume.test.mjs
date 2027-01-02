// `claude --resume <id>`: which seat the reopened conversation takes back by itself — run against the real listener.
// (2027-01-02, a member: "ayni --resume yi bi daha calistirdigimda baska odadaki bi koltuga oturdu".)
//
// The rule: the seat the conversation was LAST working in; never one it let go of by moving to another seat; never one
// another open window holds — idle (its listener runs), mid-turn (a tool call in the last minutes), or another runtime's;
// one seat unless the session conducts; nothing when it already holds one; and once taken, never again.

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { makeMachine, startRany, runListener, claudeSeat, codexSeat, history, reattachOk, norm } from './listen-harness.mjs'

const ME = 'sess-resumed'
const OTHER = 'sess-other-window'
const A = '131517287868923924'
const B = '131526972860792852'
const C = '131600000000000001'
const CH = { [A]: '131517087410552832', [B]: '131500000000000002', [C]: '131500000000000003' }

const iso = (minAgo) => new Date(Date.now() - minAgo * 60_000).toISOString()
const reattachRoute = { '/personas/@self/rooms/([0-9]+)/reattach': ({ path }) => { const id = path.split('/')[4]; return reattachOk(id, CH[id] ?? '1', `seat-${id}`) } }
const reattached = (rany) => rany.calls.filter((c) => /\/reattach$/.test(c.path)).map((c) => c.path.split('/')[4])

/** One resumed run: the window of session ME in `dir`, a turn after its first (reminded), no event. */
async function resume(m, rany, dir, extra = {}) {
  m.reminded(ME, dir)
  return runListener(m, rany, { dir, sid: ME, timeoutMs: 2500, ...extra })
}

async function withMachine(fn, routes = reattachRoute) {
  const m = makeMachine()
  const rany = await startRany({ routes })
  try { await fn(m, rany, m.dir('ttgorchestrator')) } finally { await rany.close(); m.cleanup() }
}

describe('resume: of the seats this conversation held, the one it was last working in', { concurrency: 6 }, () => {
  // Every ordering of the file and of the join stamps: only `seen` (the last turn in the seat) may decide.
  const ORDERS = [[A, B], [B, A]]
  const JOINS = [{ [A]: iso(1), [B]: iso(300) }, { [A]: iso(300), [B]: iso(1) }]
  for (const order of ORDERS) for (const [ji, joins] of JOINS.entries()) for (const last of [A, B]) {
    it(`file order ${order.map((x) => x.slice(-2)).join(',')} · joins #${ji} · last worked in …${last.slice(-2)} → takes …${last.slice(-2)}`, () => withMachine(async (m, rany, dir) => {
      const repo = {}
      for (const id of order) repo[id] = history('claude', CH[id], `seat-${id}`, {
        lastJoined: joins[id], sessions: [{ id: ME, ts: iso(400), seen: id === last ? iso(2) : iso(200) }],
      })
      m.seatHistory({ [norm(dir)]: repo })
      m.bindings({})
      const r = await resume(m, rany, dir)
      assert.equal(r.code, 2, r.log)
      assert.deepEqual(reattached(rany), [last])
      assert.equal(m.readBindings()[last]?.sessionId, ME)
      assert.equal(m.readBindings()[last === A ? B : A], undefined, 'one seat, not both')
    }))
  }
})

describe('resume: seats it must NOT take', { concurrency: 6 }, () => {
  const CASES = [
    { id: 'the seat was released (the conversation moved to another seat)', setup: (m, dir) => {
      m.seatHistory({ [norm(dir)]: { [A]: history('claude', CH[A], 'a', { sessions: [{ id: ME, seen: iso(1), releasedAt: iso(1) }] }) } })
      m.bindings({})
    } },
    { id: 'another open window holds it (its listener runs)', setup: (m, dir) => {
      m.seatHistory({ [norm(dir)]: { [A]: history('claude', CH[A], 'a', { sessions: [{ id: ME, seen: iso(1) }] }) } })
      m.bindings({ [A]: claudeSeat(dir, OTHER, CH[A], 'a') })
      m.liveSession(OTHER)
    } },
    { id: 'another window holds it MID-TURN (no listener; a tool call 2 min ago)', setup: (m, dir) => {
      m.seatHistory({ [norm(dir)]: { [A]: history('claude', CH[A], 'a', { sessions: [{ id: ME, seen: iso(1) }] }) } })
      m.bindings({ [A]: claudeSeat(dir, OTHER, CH[A], 'a') })
      m.busySession(OTHER, 2 * 60_000)
    } },
    { id: 'a Codex thread holds it', setup: (m, dir) => {
      m.seatHistory({ [norm(dir)]: { [A]: history('claude', CH[A], 'a', { sessions: [{ id: ME, seen: iso(1) }] }) } })
      m.bindings({ [A]: codexSeat(dir, 'thread-9', CH[A], 'wise guy') })
    } },
    { id: 'seat-history says Codex joined it', setup: (m, dir) => {
      m.seatHistory({ [norm(dir)]: { [A]: history('codex', CH[A], 'wise guy', { sessions: [{ id: ME, seen: iso(1) }] }) } })
      m.bindings({})
    } },
    { id: 'its newest session is another conversation', setup: (m, dir) => {
      m.seatHistory({ [norm(dir)]: { [A]: history('claude', CH[A], 'a', { sessions: [{ id: OTHER, seen: iso(1) }, { id: ME, seen: iso(50) }] }) } })
      m.bindings({})
    } },
    { id: 'this window already holds another seat', setup: (m, dir) => {
      m.seatHistory({ [norm(dir)]: {
        [A]: history('claude', CH[A], 'a', { sessions: [{ id: ME, seen: iso(1) }] }),
        [B]: history('claude', CH[B], 'b', { sessions: [{ id: ME, seen: iso(9) }] }),
      } })
      m.bindings({ [B]: claudeSeat(dir, ME, CH[B], 'b') })
    } },
    { id: 'the seat lives in another repository', setup: (m, dir) => {
      m.seatHistory({ [norm(dir) + '-other']: { [A]: history('claude', CH[A], 'a', { sessions: [{ id: ME, seen: iso(1) }] }) } })
      m.bindings({})
    } },
  ]
  for (const c of CASES) {
    it(c.id, () => withMachine(async (m, rany, dir) => {
      c.setup(m, dir)
      const before = m.readBindings()
      const r = await resume(m, rany, dir)
      assert.deepEqual(reattached(rany), [], `took a seat it must not: ${r.out.slice(0, 300)}`)
      for (const [id, e] of Object.entries(before)) assert.deepEqual(m.readBindings()[id], e, `binding ${id} untouched`)
    }))
  }
})

describe('resume: a busy window\'s seat becomes takeable once it is really gone', { concurrency: 6 }, () => {
  for (const [agoMin, takes] of [[1, false], [10, false], [19, false], [21, true], [120, true]]) {
    it(`other window's last tool call ${agoMin} min ago → ${takes ? 'taken' : 'left alone'}`, () => withMachine(async (m, rany, dir) => {
      m.seatHistory({ [norm(dir)]: { [A]: history('claude', CH[A], 'a', { sessions: [{ id: ME, seen: iso(1) }] }) } })
      m.bindings({ [A]: claudeSeat(dir, OTHER, CH[A], 'a') })
      m.busySession(OTHER, agoMin * 60_000)
      await resume(m, rany, dir)
      assert.deepEqual(reattached(rany), takes ? [A] : [])
    }))
  }
  it('a dead listener pid (the window crashed) does not protect the seat', () => withMachine(async (m, rany, dir) => {
    m.seatHistory({ [norm(dir)]: { [A]: history('claude', CH[A], 'a', { sessions: [{ id: ME, seen: iso(1) }] }) } })
    m.bindings({ [A]: claudeSeat(dir, OTHER, CH[A], 'a') })
    m.liveSession(OTHER, 2 ** 22 + 12345) // no such process
    await resume(m, rany, dir)
    assert.deepEqual(reattached(rany), [A])
  }))
})

describe('resume: once, and never a seat it moved away from', { concurrency: 4 }, () => {
  it('a second turn end after taking the seat does nothing', () => withMachine(async (m, rany, dir) => {
    m.seatHistory({ [norm(dir)]: { [A]: history('claude', CH[A], 'a', { sessions: [{ id: ME, seen: iso(1) }] }) } })
    m.bindings({})
    await resume(m, rany, dir)
    assert.deepEqual(reattached(rany), [A])
    await resume(m, rany, dir)
    assert.deepEqual(reattached(rany), [A], 'no second reattach')
  }))

  it('moving to seat B (/rany-rejoin B) releases A; losing B later brings back B, not A', () => withMachine(async (m, rany, dir) => {
    m.seatHistory({ [norm(dir)]: {
      [A]: history('claude', CH[A], 'a', { sessions: [{ id: ME, seen: iso(1) }] }),
      [B]: history('claude', CH[B], 'b', { sessions: [{ id: ME, seen: iso(90) }] }),
    } })
    m.bindings({ [A]: claudeSeat(dir, ME, CH[A], 'a') })
    await runListener(m, rany, { dir, sid: ME, args: ['--rejoin', B] })
    assert.equal(m.readBindings()[A], undefined, 'A released')
    assert.equal(m.readBindings()[B]?.sessionId, ME)
    assert.ok(m.readSeatHistory()[norm(dir)][A].sessions[0].releasedAt, 'A marked released in seat-history')
    // The turn ends: still holding B, nothing changes.
    await resume(m, rany, dir)
    assert.deepEqual(reattached(rany), [B])
    // B's binding is lost (the file was rewritten by another writer): the resume rule must pick B, never A.
    m.bindings({})
    await resume(m, rany, dir)
    assert.deepEqual(reattached(rany), [B, B])
    assert.equal(m.readBindings()[A], undefined)
  }))

  it('the released mark clears when the seat is held again (taken back deliberately)', () => withMachine(async (m, rany, dir) => {
    m.seatHistory({ [norm(dir)]: { [A]: history('claude', CH[A], 'a', { sessions: [{ id: ME, seen: iso(1), releasedAt: iso(1) }] }) } })
    m.bindings({})
    await runListener(m, rany, { dir, sid: ME, args: ['--rejoin', A] })
    assert.equal(m.readBindings()[A]?.sessionId, ME)
    const s = m.readSeatHistory()[norm(dir)][A].sessions[0]
    assert.equal(s.id, ME)
    assert.equal(s.releasedAt, undefined)
  }))

  it('a seat the server no longer has is forgotten, and not asked for again', () => withMachine(async (m, rany, dir) => {
    m.seatHistory({ [norm(dir)]: { [A]: history('claude', CH[A], 'a', { sessions: [{ id: ME, seen: iso(1) }] }) } })
    m.bindings({})
    await resume(m, rany, dir)
    assert.deepEqual(reattached(rany), [A])
    assert.equal(m.readSeatHistory()[norm(dir)]?.[A], undefined, 'forgotten')
    await resume(m, rany, dir)
    assert.deepEqual(reattached(rany), [A], 'not asked again')
  }, { '/personas/@self/rooms/([0-9]+)/reattach': { __status: 404, body: { error: 'no_agent' } } }))
})

describe('resume: never costs another window its binding', { concurrency: 4 }, () => {
  it('other windows\' seats and boards survive a take-back untouched', () => withMachine(async (m, rany, dir) => {
    const others = {
      [B]: claudeSeat(dir, OTHER, CH[B], 'b'),
      [C]: codexSeat(dir, 't-1', CH[C], 'wise guy'),
      '900': { dir, agent: 'claude', sessionId: OTHER, ts: 1, boardName: 'General' },
      '901': dir,
    }
    m.seatHistory({ [norm(dir)]: { [A]: history('claude', CH[A], 'a', { sessions: [{ id: ME, seen: iso(1) }] }) } })
    m.bindings(others)
    m.liveSession(OTHER)
    await resume(m, rany, dir)
    const after = m.readBindings()
    assert.equal(after[A]?.sessionId, ME)
    for (const [id, e] of Object.entries(others)) assert.deepEqual(after[id], e, `binding ${id} kept`)
  }))

  it('a torn bindings.json is never overwritten (it would wipe every window\'s seats)', () => withMachine(async (m, rany, dir) => {
    m.seatHistory({ [norm(dir)]: { [A]: history('claude', CH[A], 'a', { sessions: [{ id: ME, seen: iso(1) }] }) } })
    m.writeJson('bindings.json', {})
    const torn = '{"boards":{"' + B + '":{"dir":"x","agent":"claude","sessionId":"' + OTHER + '"'
    const { writeFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    writeFileSync(join(m.rany, 'bindings.json'), torn)
    await resume(m, rany, dir)
    const { readFileSync } = await import('node:fs')
    assert.equal(readFileSync(join(m.rany, 'bindings.json'), 'utf8'), torn, 'left exactly as it was')
  }))
})

describe('resume: the window\'s own Claude Code process decides whether it is open', { concurrency: 4 }, () => {
  const setup = (m, dir) => {
    m.seatHistory({ [norm(dir)]: { [A]: history('claude', CH[A], 'a', { sessions: [{ id: ME, seen: iso(1) }] }) } })
    m.bindings({ [A]: claudeSeat(dir, OTHER, CH[A], 'a') })
  }
  it('a 40-minute build (last tool call long ago, Claude Code running) keeps its seat', () => withMachine(async (m, rany, dir) => {
    setup(m, dir); m.ownerSession(OTHER); m.busySession(OTHER, 40 * 60_000)
    await resume(m, rany, dir)
    assert.deepEqual(reattached(rany), [])
  }))
  it('a crashed window (Claude Code gone, tool-call stamp fresh) gives its seat up at once', () => withMachine(async (m, rany, dir) => {
    setup(m, dir); m.ownerSession(OTHER, 2 ** 22 + 999); m.busySession(OTHER, 0)
    await resume(m, rany, dir)
    assert.deepEqual(reattached(rany), [A])
  }))
  it('the owner process decides over a live-looking listener pid of a dead window', () => withMachine(async (m, rany, dir) => {
    setup(m, dir); m.ownerSession(OTHER, 2 ** 22 + 998); m.liveSession(OTHER)
    await resume(m, rany, dir)
    assert.deepEqual(reattached(rany), [A])
  }))
})

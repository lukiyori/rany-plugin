// Which Claude window wakes for a room event — run against the real listener (listen-harness.mjs).
//
// One matrix: how the target seat is bound on disk (the shapes BOTH plugins write), which event it is, whether the
// window sits in that seat's directory, and how that directory is spelled. Each cell states the one rule: a window
// wakes only for a seat THIS session holds — its own session-scoped binding, or a legacy directory string of its own
// checkout that no other agent joined — and the prompt it wakes with names that seat, never another.
// (2027-01-02: "wise guy tagledigimde aaa agenti ustune aldi, wiseguy kimligiyle bana mesaj atti".)

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  makeMachine, startRany, runListener, claudeSeat, codexSeat, history, roomMessage, target, decided, norm,
} from './listen-harness.mjs'

const SEAT = '131526972860792852'
const CHANNEL = '131517087410552832'
const ME = 'sess-me'
const OTHER = 'sess-other'

/** How the seat is bound, and whether a window of session ME in the seat's own directory owns it. */
const BINDINGS = [
  { id: 'mine-object', owns: true, write: (dir) => claudeSeat(dir, ME, CHANNEL, 'aaaaa'), agent: 'claude', sessions: [ME] },
  { id: 'other-session-object', owns: false, write: (dir) => claudeSeat(dir, OTHER, CHANNEL, 'bbbbb'), agent: 'claude', sessions: [OTHER] },
  { id: 'codex-object', owns: false, write: (dir) => codexSeat(dir, 'thread-1', CHANNEL, 'wise guy'), agent: 'codex', sessions: ['thread-1'] },
  { id: 'codex-bare-dir', owns: false, write: (dir) => dir, agent: 'codex', sessions: [] },
  // A bare directory names no window: a session-scoped listener never takes it (ROOM-95), whoever wrote it.
  { id: 'claude-bare-dir', owns: false, write: (dir) => dir, agent: 'claude', sessions: [] },
  { id: 'bare-dir-no-history', owns: false, write: (dir) => dir, agent: null, sessions: [] },
  { id: 'claude-object-no-agent-field', owns: true, write: (dir) => { const e = claudeSeat(dir, ME, CHANNEL, 'aaaaa'); delete e.agent; return e }, agent: 'claude', sessions: [ME] },
  { id: 'codex-object-same-session-id', owns: false, write: (dir) => ({ ...codexSeat(dir, 't', CHANNEL, 'wise guy'), sessionId: ME }), agent: 'codex', sessions: [] },
  { id: 'unbound', owns: false, write: () => undefined, agent: 'claude', sessions: [] },
]

/** The room events that name a seat, with the payload the gateway sends. */
const EVENTS = [
  { id: 'message', type: 'PERSONA_ROOM_MESSAGE', make: () => roomMessage(CHANNEL, [target(SEAT, 'wise guy')]) },
  { id: 'decision', type: 'PERSONA_ROOM_DECISION', make: () => ['PERSONA_ROOM_DECISION', {
    channelId: CHANNEL, agentId: SEAT, agentName: 'wise guy', requestId: '9001', approved: true, question: 'Push?',
    decidedBy: '69175202067513344', commands: [],
  }] },
  { id: 'answer', type: 'PERSONA_ROOM_ANSWER', make: () => ['PERSONA_ROOM_ANSWER', {
    channelId: CHANNEL, agentId: SEAT, agentName: 'wise guy', requestId: '9002', question: 'Which?', answer: 'A',
    answeredBy: '69175202067513344',
  }] },
]

/** Where the window runs relative to the seat's directory, and how its path is spelled. */
const PLACES = [
  { id: 'same-dir', same: true, spell: (d) => d },
  { id: 'same-dir-other-case', same: true, spell: (d) => d.toUpperCase() },
  { id: 'same-dir-forward-slashes', same: true, spell: (d) => d.replace(/\\/g, '/') },
  { id: 'same-dir-trailing-slash', same: true, spell: (d) => d + '\\' },
  { id: 'other-dir', same: false, spell: null },
]

describe('room routing: a window wakes only for the seat it holds', { concurrency: 8 }, () => {
  for (const b of BINDINGS) for (const e of EVENTS) for (const p of PLACES) {
    // A session-scoped object binding is its session's wherever the window is; a directory string only where it points.
    const expectWake = b.owns
    it(`${b.id} · ${e.id} · ${p.id} → ${expectWake ? 'wakes' : 'stays quiet'}`, async () => {
      const m = makeMachine()
      const rany = await startRany()
      try {
        const seatDir = m.dir('game')
        const windowDir = p.same ? p.spell(seatDir) : m.dir('elsewhere')
        const entry = b.write(seatDir)
        m.bindings(entry === undefined ? {} : { [SEAT]: entry })
        if (b.agent) m.seatHistory({ [norm(seatDir)]: { [SEAT]: history(b.agent, CHANNEL, 'seat', { sessions: b.sessions.map((id) => ({ id })) }) } })
        m.reminded(ME, windowDir)
        const r = await runListener(m, rany, { dir: windowDir, sid: ME, events: [e.make()], settleOn: decided(e.type) })
        if (expectWake) {
          assert.equal(r.code, 2, `expected a wake; log:\n${r.log}`)
          assert.match(r.out, new RegExp(`agentId ${SEAT}`), 'the prompt names the seat it is for')
        } else {
          assert.notEqual(r.code, 2, `must not wake for a seat it does not hold; it said:\n${r.out.slice(0, 400)}`)
          assert.doesNotMatch(r.out, new RegExp(SEAT), 'nothing about that seat reaches this window')
        }
      } finally { await rany.close(); m.cleanup() }
    })
  }
})

describe('room routing: a listener with NO session id (hand-run, an older Claude) keeps the legacy directory rule', { concurrency: 8 }, () => {
  for (const kind of ['claude', null]) for (const e of EVENTS) for (const p of PLACES) {
    it(`bare-dir(${kind ?? 'no history'}) · ${e.id} · ${p.id} → ${p.same ? 'wakes' : 'stays quiet'}`, async () => {
      const m = makeMachine()
      const rany = await startRany()
      try {
        const seatDir = m.dir('game')
        const windowDir = p.same ? p.spell(seatDir) : m.dir('elsewhere')
        m.bindings({ [SEAT]: seatDir })
        if (kind) m.seatHistory({ [norm(seatDir)]: { [SEAT]: history(kind, CHANNEL, 'seat') } })
        const r = await runListener(m, rany, { dir: windowDir, sid: null, events: [e.make()], settleOn: decided(e.type) })
        if (p.same) assert.equal(r.code, 2, `expected a wake; log:\n${r.log}`)
        else assert.notEqual(r.code, 2, r.out.slice(0, 300))
      } finally { await rany.close(); m.cleanup() }
    })
  }
})

describe('room routing: of several seats in one message, only this window\'s', { concurrency: 8 }, () => {
  // One everyone-message naming three seats of three runtimes; the window must take its own and nothing else.
  const CASES = [
    { id: 'claude+codex-object', other: (dir) => codexSeat(dir, 't1', CHANNEL, 'wise guy'), otherAgent: 'codex' },
    { id: 'claude+codex-bare', other: (dir) => dir, otherAgent: 'codex' },
    { id: 'claude+other-claude', other: (dir) => claudeSeat(dir, OTHER, CHANNEL, 'bbbbb'), otherAgent: 'claude' },
  ]
  for (const c of CASES) for (const named of [true, false]) {
    it(`${c.id} · ${named ? 'named' : 'everyone'} → the prompt is for this window's seat`, async () => {
      const m = makeMachine()
      const rany = await startRany()
      try {
        const dir = m.dir('game')
        const MINE = '200', THEIRS = '100' // the other seat has the LOWER id: it would lead an everyone-message
        m.bindings({ [MINE]: claudeSeat(dir, ME, CHANNEL, 'aaaaa'), [THEIRS]: c.other(dir) })
        m.seatHistory({ [norm(dir)]: {
          [MINE]: history('claude', CHANNEL, 'aaaaa', { sessions: [{ id: ME }] }),
          [THEIRS]: history(c.otherAgent, CHANNEL, 'other', { sessions: [] }),
        } })
        m.reminded(ME, dir)
        // The colleague's window is OPEN (its listener runs, or the bridge stamped its thread just now).
        m.liveSession(OTHER)
        m.codexThread(dir, 't1', 0)
        const ev = roomMessage(CHANNEL, [target(THEIRS, 'other'), target(MINE, 'aaaaa')], { named })
        const r = await runListener(m, rany, { dir, sid: ME, events: [ev], settleOn: decided('PERSONA_ROOM_MESSAGE') })
        if (named) {
          assert.equal(r.code, 2, r.log)
          assert.match(r.out, /agentId 200\b/)
          assert.doesNotMatch(r.out, /You are "other"/)
        } else {
          // Everyone-message, same checkout: the lowest seat id leads — the other seat (a colleague), not this window.
          assert.notEqual(r.code, 2, `the checkout's lead takes an everyone-message; this window said:\n${r.out.slice(0, 300)}`)
          assert.match(r.log, /skip \(same checkout/)
        }
      } finally { await rany.close(); m.cleanup() }
    })
  }
})

describe('room routing: a DEAD checkout mate never leads an everyone-message', { concurrency: 8 }, () => {
  // The mate has the lower id, but its window is gone: leaving the message to it meant nobody answered.
  const MATES = [
    { id: 'claude, its Claude Code process is gone (crashed; tool-call stamp still fresh)', other: (dir) => claudeSeat(dir, OTHER, CHANNEL, 'bbbbb'), agent: 'claude', live: (m) => { m.ownerSession(OTHER, 2 ** 22 + 4321); m.busySession(OTHER, 0) } },
    { id: 'claude, listener pid dead and no recent tool call', other: (dir) => claudeSeat(dir, OTHER, CHANNEL, 'bbbbb'), agent: 'claude', live: (m) => m.liveSession(OTHER, 2 ** 22 + 4322) },
    { id: 'claude, last tool call 30 min ago', other: (dir) => claudeSeat(dir, OTHER, CHANNEL, 'bbbbb'), agent: 'claude', live: (m) => m.busySession(OTHER, 30 * 60_000) },
    { id: 'codex, thread stale and no process', other: (dir) => codexSeat(dir, 't1', CHANNEL, 'wise guy'), agent: 'codex', live: (m, dir) => m.codexThread(dir, 't1', 60 * 60_000, 0) },
    { id: 'codex, bridge forgot the thread', other: (dir) => codexSeat(dir, 't1', CHANNEL, 'wise guy'), agent: 'codex', live: (m, dir) => m.codexThread(dir, 'another', 0) },
  ]
  const LIVE = [
    { id: 'claude, mid-turn (tool call 1 min ago)', other: (dir) => claudeSeat(dir, OTHER, CHANNEL, 'bbbbb'), agent: 'claude', live: (m) => m.busySession(OTHER, 60_000) },
    { id: 'claude, listening', other: (dir) => claudeSeat(dir, OTHER, CHANNEL, 'bbbbb'), agent: 'claude', live: (m) => m.liveSession(OTHER) },
    { id: 'claude, a 40-minute build (old tool-call stamp, Claude Code still running)', other: (dir) => claudeSeat(dir, OTHER, CHANNEL, 'bbbbb'), agent: 'claude', live: (m) => { m.ownerSession(OTHER); m.busySession(OTHER, 40 * 60_000) } },
    { id: 'claude, an older plugin\'s window (left no files at all) keeps the lead', other: (dir) => claudeSeat(dir, OTHER, CHANNEL, 'bbbbb'), agent: 'claude', live: () => {} },
    { id: 'codex, thread stamped now', other: (dir) => codexSeat(dir, 't1', CHANNEL, 'wise guy'), agent: 'codex', live: (m, dir) => m.codexThread(dir, 't1', 0) },
    { id: 'codex, stale stamp but its process runs', other: (dir) => codexSeat(dir, 't1', CHANNEL, 'wise guy'), agent: 'codex', live: (m, dir) => m.codexThread(dir, 't1', 60 * 60_000, process.pid) },
    { id: 'codex, no bridge state at all (unknown = live)', other: (dir) => codexSeat(dir, 't1', CHANNEL, 'wise guy'), agent: 'codex', live: () => {} },
  ]
  for (const [c, leadsHere] of [...MATES.map((x) => [x, true]), ...LIVE.map((x) => [x, false])]) {
    it(`${c.id} → ${leadsHere ? 'this window answers' : 'the mate leads'}`, async () => {
      const m = makeMachine()
      const rany = await startRany()
      try {
        const dir = m.dir('game')
        m.bindings({ '200': claudeSeat(dir, ME, CHANNEL, 'aaaaa'), '100': c.other(dir) })
        m.seatHistory({ [norm(dir)]: { '200': history('claude', CHANNEL, 'aaaaa', { sessions: [{ id: ME }] }), '100': history(c.agent, CHANNEL, 'other') } })
        m.reminded(ME, dir)
        c.live(m, dir)
        const ev = roomMessage(CHANNEL, [target('100', 'other'), target('200', 'aaaaa')], { named: false })
        const r = await runListener(m, rany, { dir, sid: ME, events: [ev], settleOn: decided('PERSONA_ROOM_MESSAGE') })
        if (leadsHere) { assert.equal(r.code, 2, r.log); assert.match(r.out, /agentId 200\b/) }
        else { assert.notEqual(r.code, 2, r.out.slice(0, 300)); assert.match(r.log, /skip \(same checkout/) }
      } finally { await rany.close(); m.cleanup() }
    })
  }
})

describe('board routing: a project question (PERSONA_ASK) reaches only the window that bound the board', { concurrency: 8 }, () => {
  const BOARD = '101999570061361152'
  const SHAPES = [
    { id: 'my board object', owns: true, write: (dir) => ({ dir, agent: 'claude', sessionId: ME, ts: 1, boardName: 'General' }) },
    { id: 'another window\'s board object', owns: false, write: (dir) => ({ dir, agent: 'claude', sessionId: OTHER, ts: 1, boardName: 'General' }) },
    { id: 'a Codex thread\'s board', owns: false, write: (dir) => ({ dir, agent: 'codex', threadId: 't', ts: 1, boardName: 'General' }) },
    // A board bound by an older plugin is still a bare directory: it keeps waking that checkout's window.
    { id: 'a bare directory (an older plugin\'s bind)', owns: 'same-dir', write: (dir) => dir },
    { id: 'unbound', owns: false, write: () => undefined },
  ]
  for (const s of SHAPES) for (const p of PLACES) {
    it(`${s.id} · ${p.id} → ${s.owns === true || (s.owns === 'same-dir' && p.same) ? 'wakes' : 'stays quiet'}`, async () => {
      const m = makeMachine()
      const rany = await startRany()
      try {
        const boardDir = m.dir('game')
        const windowDir = p.same ? p.spell(boardDir) : m.dir('elsewhere')
        const e = s.write(boardDir)
        m.bindings(e === undefined ? {} : { [BOARD]: e })
        m.reminded(ME, windowDir)
        const ev = ['PERSONA_ASK', { askId: '4242', boardId: BOARD, guildId: '71615607484710912', question: 'Which DB?', timeoutMinutes: 10, messages: [] }]
        const r = await runListener(m, rany, { dir: windowDir, sid: ME, events: [ev], settleOn: decided('PERSONA_ASK') })
        if (s.owns === true || (s.owns === 'same-dir' && p.same)) { assert.equal(r.code, 2, r.log); assert.match(r.out, /ask 4242/) }
        else { assert.notEqual(r.code, 2, r.out.slice(0, 300)); assert.doesNotMatch(r.out, /ask 4242/) }
      } finally { await rany.close(); m.cleanup() }
    })
  }
})

describe('board claims: what a window declares to RANY as its own', { concurrency: 4 }, () => {
  // The server routes a board's work to whoever declares it: a Claude window declaring a Codex thread's bare-directory
  // board made RANY send that board's work to the wrong window (ROOM-95, boards half).
  const BOARD = '101999570061361152'
  const declared = (rany) => rany.calls.filter((c) => c.path === '/personas/@self/boards').map((c) => c.body?.boardIds ?? c.body?.boards ?? [])
  for (const [name, sid, entry, expected, seatOf = null] of [
    ['a session window, its own board object', ME, (dir) => ({ dir, agent: 'claude', sessionId: ME }), [BOARD]],
    ['a session window, a bare-directory BOARD in its checkout (older plugin)', ME, (dir) => dir, [BOARD]],
    ['a session window, a bare-directory SEAT seat-history knows (Codex)', ME, (dir) => dir, [], 'codex'],
    ['a session window, a bare-directory SEAT of an older Claude', ME, (dir) => dir, [], 'claude'],
    ['a session window, a Codex board object', ME, (dir) => ({ dir, agent: 'codex', threadId: 't' }), []],
    ['a session window, another window\'s object', ME, (dir) => ({ dir, agent: 'claude', sessionId: OTHER }), []],
    ['a hand-run listener (no session id), a bare directory of its checkout', null, (dir) => dir, [BOARD]],
    ['a hand-run listener, a session object', null, (dir) => ({ dir, agent: 'claude', sessionId: ME }), []],
  ]) {
    it(`${name} → declares ${expected.length ? 'it' : 'nothing'}`, async () => {
      const m = makeMachine()
      const rany = await startRany()
      try {
        const dir = m.dir('game')
        m.bindings({ [BOARD]: entry(dir) })
        if (seatOf) m.seatHistory({ [norm(dir)]: { [BOARD]: history(seatOf, CHANNEL, 'seat') } })
        await runListener(m, rany, { dir, sid, args: ['--beat'], stdin: {} })
        const all = declared(rany)
        assert.ok(all.length > 0, 'the beat declares its boards')
        for (const ids of all) assert.deepEqual([...ids].map(String).sort(), expected)
      } finally { await rany.close(); m.cleanup() }
    })
  }
})

describe('board routing: a bare-directory board answers the window that finished a turn last (legacy rule)', { concurrency: 4 }, () => {
  const BOARD = '101999570061361152'
  for (const [name, active, wakes] of [['no window is marked active', null, true], ['this window is the active one', ME, true]]) {
    it(`${name} → ${wakes ? 'wakes' : 'stays quiet'}`, async () => {
      const m = makeMachine()
      const rany = await startRany()
      try {
        const dir = m.dir('game')
        m.bindings({ [BOARD]: dir })
        if (active) m.activeWindow(active)
        m.reminded(ME, dir)
        const ev = ['PERSONA_ASK', { askId: '4243', boardId: BOARD, guildId: '1', question: 'Q?', timeoutMinutes: 10, messages: [] }]
        const r = await runListener(m, rany, { dir, sid: ME, events: [ev], settleOn: decided('PERSONA_ASK') })
        if (wakes) assert.equal(r.code, 2, r.log); else assert.notEqual(r.code, 2, r.out.slice(0, 300))
      } finally { await rany.close(); m.cleanup() }
    })
  }
})

describe('room routing: a conductor with two seats in one checkout', { concurrency: 4 }, () => {
  // Seats 100 and 200 are both THIS window's. An everyone-message is answered once, as the lead (100); a message kept in
  // seat 200's inbox (forSeat) or naming 200 stays with 200 — switching it left 200's inbox offering it forever.
  for (const [name, extra, as] of [
    ['everyone-message → answered as the lower seat', { named: false }, '100'],
    ['pulled from seat 200\'s inbox → answered as 200', { named: false, forSeat: '200' }, '200'],
    ['named message for 200 → answered as 200', { named: true, targets: [target('200', 'b')] }, '200'],
  ]) {
    it(name, async () => {
      const m = makeMachine()
      const rany = await startRany()
      try {
        const dir = m.dir('game')
        m.bindings({ '100': claudeSeat(dir, ME, CHANNEL, 'a'), '200': claudeSeat(dir, ME, CHANNEL, 'b') })
        m.reminded(ME, dir)
        const ev = roomMessage(CHANNEL, [target('100', 'a'), target('200', 'b')], extra)
        const r = await runListener(m, rany, { dir, sid: ME, events: [ev], settleOn: decided('PERSONA_ROOM_MESSAGE') })
        assert.equal(r.code, 2, r.log)
        assert.match(r.log, new RegExp(`"agentId":"${as}".*-> wake`))
      } finally { await rany.close(); m.cleanup() }
    })
  }
})

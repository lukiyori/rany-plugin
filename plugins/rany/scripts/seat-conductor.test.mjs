// node --test plugins/rany/scripts/seat-conductor.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CONDUCTOR_MAX_DEFAULT, LEDGER_KEEP, addLedgerLine, canAddSeat, conductorSummary, conductorWake, isConductor,
  normalizeState, seatOfWorktree, seatsToReleaseOnOff, sessionSeats, setConductor, setSubAgent, subAgentFor, subAgentName, subAgentRules, worktreePath,
} from './seat-conductor.mjs'

const seat = (sid, channelId, name, ts) => ({ dir: '/r', agent: 'claude', sessionId: sid, ts, room: { channelId, name } })

test('a session is a conductor only after it was turned on, and off again forgets it', () => {
  let s = normalizeState(null)
  assert.equal(isConductor(s, 'a'), false)
  s = setConductor(s, 'a', true, 1)
  assert.equal(isConductor(s, 'a'), true)
  assert.equal(isConductor(s, 'b'), false, 'another session keeps the one-seat rule')
  s = setConductor(s, 'a', false)
  assert.equal(isConductor(s, 'a'), false)
  assert.equal(isConductor(setConductor(s, null, true), null), false, 'no session id, no conductor')
})

test('a broken state file reads as nobody conducting', () => {
  for (const raw of [undefined, 'x', 42, { sessions: 'nope' }, []]) assert.deepEqual(normalizeState(raw), { sessions: {} })
})

test('the seats of one session are its room bindings only, oldest first', () => {
  const boards = { '3': seat('a', 'c3', 'C', 30), '1': seat('a', 'c1', 'A', 10), '2': seat('b', 'c2', 'B', 20),
    board: { dir: '/r', sessionId: 'a', ts: 5 }, bare: '/r' }
  assert.deepEqual(sessionSeats(boards, 'a').map((s) => s.id), ['1', '3'])
})

test('the cap counts new seats only: a seat already held may always come back', () => {
  const boards = {}
  for (let i = 0; i < CONDUCTOR_MAX_DEFAULT; i++) boards[String(i)] = seat('a', `c${i}`, `S${i}`, i)
  assert.equal(canAddSeat(boards, 'a', '99'), false, 'a seventh room is refused')
  assert.equal(canAddSeat(boards, 'a', '2'), true, 'a rejoin of a held seat is not a new seat')
  assert.equal(canAddSeat(boards, 'b', '99'), true, 'another session has its own count')
  assert.equal(canAddSeat({ '1': seat('a', 'c', 'S', 1) }, 'a', '2', 1), false, 'seats.conductorMax is honoured')
})

test('conductor off keeps the newest seat and lets the rest go', () => {
  const boards = { '1': seat('a', 'c1', 'A', 10), '2': seat('a', 'c2', 'B', 20), '3': seat('a', 'c3', 'C', 30) }
  assert.deepEqual(seatsToReleaseOnOff(boards, 'a').map((s) => s.id), ['1', '2'])
})

test('the ledger keeps the last lines per seat, flattened and trimmed', () => {
  let s = setConductor({}, 'a', true, 0)
  for (let i = 0; i < LEDGER_KEEP + 3; i++) s = addLedgerLine(s, 'a', '7', `line ${i}\n  more`, i)
  const lines = s.sessions.a.ledger['7']
  assert.equal(lines.length, LEDGER_KEEP)
  assert.equal(lines.at(-1).text, `line ${LEDGER_KEEP + 2} more`)
  assert.equal(addLedgerLine(s, 'a', '7', '   ', 99).sessions.a.ledger['7'].length, LEDGER_KEEP, 'an empty line adds nothing')
})

test('a sub-agent is remembered per seat and forgotten when cleared', () => {
  let s = setSubAgent({}, 'a', '7', 'agent-x')
  assert.equal(s.sessions.a.agents['7'], 'agent-x')
  s = setSubAgent(s, 'a', '7', null)
  assert.equal(s.sessions.a.agents['7'], undefined)
})

test('the wake tells the main thread to hand the event on, never to work it', () => {
  const fresh = conductorWake({ seatId: '7', seatName: 'Damien', channelId: '100', agentRef: null, listen: '/p/listen.mjs', event: 'EV' })
  assert.match(fresh, /do NOT do this room's work in the main thread/)
  assert.match(fresh, /--brief 7/)
  assert.match(fresh, /--conduct-agent 7/)
  assert.match(fresh, /──── EVENT for room-7 ────\nEV\n──── end of EVENT ────$/)
  const running = conductorWake({ seatId: '7', seatName: 'Damien', channelId: '100', agentRef: 'agent-x', listen: '/p/listen.mjs', event: 'EV' })
  assert.match(running, /SendMessage it the EVENT below/)
  assert.match(running, /room-7 = agent-x/)
})

test('a sub-agent works in its own checkout next to the repository', () => {
  assert.equal(worktreePath('/w/Rany', '7'), '/w/.rany-wt/7')
  assert.equal(worktreePath('E:\\Works\\Rany\\', '7', '\\'), 'E:\\Works\\.rany-wt\\7')
  const rules = subAgentRules({ seatId: '7', channelId: '100', worktree: '/w/.rany-wt/7', repoDir: '/w/Rany' })
  assert.match(rules, /agentId 7 in channel 100/)
  assert.match(rules, /worktree add "\/w\/.rany-wt\/7"/)
  assert.match(rules, /LEDGER line/)
  assert.equal(subAgentName('7'), 'room-7')
})

test('the summary lists each room with its sub-agent and latest ledger lines', () => {
  const boards = { '1': seat('a', 'c1', 'A', 10), '2': seat('a', 'c2', 'B', 20) }
  let s = setSubAgent(setConductor({}, 'a', true), 'a', '1', 'agent-1')
  s = addLedgerLine(s, 'a', '1', 'pushed 0607; waits on card 13', Date.UTC(2026, 11, 27, 21, 5))
  const text = conductorSummary(s, boards, 'a')
  assert.match(text, /conductor of 2 rooms/)
  assert.match(text, /"A" \(agentId 1, room c1\) — sub-agent room-1 = agent-1/)
  assert.match(text, /"B" .* \(not started\)/)
  assert.match(text, /pushed 0607; waits on card 13/)
  assert.match(conductorSummary({}, boards, 'a'), /not a conductor/)
})

test('a tool call belongs to the seat whose checkout it runs in', () => {
  assert.equal(seatOfWorktree('E:\\Works\\.rany-wt\\123\\src', ''), '123')
  assert.equal(seatOfWorktree('/w/Rany', 'git -C "/w/.rany-wt/456" push origin HEAD:x'), '456')
  assert.equal(seatOfWorktree('/w/.rany-wt/1', 'cd /w/.rany-wt/2'), '1', 'the cwd wins over the command')
  assert.equal(seatOfWorktree('/w/Rany', 'git push'), null)
  assert.equal(seatOfWorktree('/w/.rany-wtx/9', ''), null)
})

test('a channel that becomes a work room keeps the sub-agent that answered there', () => {
  const s = setSubAgent(setSubAgent({}, 'a', '7', 'agent-room'), 'a', '7@200', 'agent-200')
  assert.equal(isConductor(s, 'a'), false, 'keeping a sub-agent does not turn conductor mode on')
  assert.equal(subAgentFor(s, 'a', '9', { roomChannelId: '200' }), 'agent-200', 'the new seat in that channel')
  assert.equal(subAgentFor(s, 'a', '9', { roomChannelId: '201' }), null)
  assert.equal(subAgentFor(s, 'a', '7', { roomChannelId: '100' }), 'agent-room')
  const on = setConductor(s, 'a', true)
  assert.equal(isConductor(on, 'a'), true)
  assert.equal(on.sessions.a.agents['7@200'], 'agent-200', 'turning conductor mode on keeps them')
})

test('a card decision names the other sub-agents of the seat that may have asked', () => {
  const text = conductorWake({ seatId: '7', seatName: 'S', channelId: '100', agentRef: 'x', listen: '/l', event: 'EV',
    others: [{ key: '7@200', ref: 'agent-200' }] })
  assert.match(text, /filed it[^]*7@200 = agent-200/)
})

test('a one-seat session works its own room in the repository itself, a server channel in its own checkout', () => {
  const base = { seatId: '7', channelId: '100', worktree: '/w/.rany-wt/7', repoDir: '/w/Rany', single: true }
  assert.match(subAgentRules(base), /Work in \/w\/Rany\./)
  assert.doesNotMatch(subAgentRules(base), /worktree add/)
  assert.match(subAgentRules({ ...base, mentionChannelId: '200' }), /worktree add/)
  assert.equal(seatOfWorktree('/w/.rany-wt/7-200/src'), '7', 'its approvals are still the seat\'s')
})

// node --test plugins/rany/scripts/mail.test.mjs
//
// Which mailbox a work-room seat sends from (db/0587): the owner picks one address per seat in RANY, and the plugin —
// the only place holding the app passwords — refuses a send from any other address for that seat.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { heldSeats, seatSender, applySeatSender } from './mail.mjs'

const bindings = {
  '11': { dir: 'E:\\Works\\Repo', room: '900', sessionId: 'sess-a' },
  '12': { dir: 'E:/Works/Repo/', room: '900', sessionId: 'sess-b' },
  '13': { dir: 'C:/other', room: '901', sessionId: 'sess-a' },
  '77': { dir: 'E:/Works/Repo' },            // a board binding, not a seat
  '78': 'E:/Works/Repo',                     // legacy board binding
}
const cfg = { accounts: { 'ops@corp.com': {}, 'Sales@Corp.com': {} }, default: 'ops@corp.com' }
const lookupOf = (map) => async (id) => {
  if (map[id] instanceof Error) throw map[id]
  return map[id] ?? null
}

test('the seats this session holds: by session id first, else by directory', () => {
  assert.deepEqual(heldSeats(bindings, { sessionId: 'sess-a', cwd: 'x' }), ['11', '13'])
  assert.deepEqual(heldSeats(bindings, { sessionId: null, cwd: 'e:/works/repo' }), ['11', '12'])
  assert.deepEqual(heldSeats(bindings, { sessionId: 'unknown', cwd: 'E:\\Works\\Repo\\' }), ['11', '12'])
  assert.deepEqual(heldSeats({}, { cwd: 'E:/x' }), [])
})

test('one held seat: its chosen address is in force, whether or not agentId is passed', async () => {
  const lookup = lookupOf({ '11': 'sales@corp.com' })
  assert.deepEqual(await seatSender({ seats: ['11'], agentId: null, lookup }), { seat: '11', mailFrom: 'sales@corp.com' })
  assert.deepEqual(await seatSender({ seats: ['11'], agentId: '11', lookup }), { seat: '11', mailFrom: 'sales@corp.com' })
})

test('a seat the session does not hold is refused', async () => {
  const r = await seatSender({ seats: ['11'], agentId: '12', lookup: lookupOf({}) })
  assert.match(r.error, /not held/)
})

test('several held seats: a bound one must be named; none bound means the old behaviour', async () => {
  const r = await seatSender({ seats: ['11', '13'], agentId: null, lookup: lookupOf({ '13': 'ops@corp.com' }) })
  assert.match(r.error, /pass agentId/)
  assert.deepEqual(await seatSender({ seats: ['11', '13'], agentId: null, lookup: lookupOf({}) }), { seat: null, mailFrom: null })
})

test('fails closed when RANY cannot be asked', async () => {
  const r = await seatSender({ seats: ['11'], agentId: null, lookup: lookupOf({ '11': new Error('offline') }) })
  assert.match(r.error, /not sending/)
})

test('no seat held: nothing is forced', async () => {
  assert.deepEqual(await seatSender({ seats: [], agentId: null, lookup: lookupOf({}) }), { seat: null, mailFrom: null })
})

test('the chosen address wins; another from is refused; a missing password says so', () => {
  assert.equal(applySeatSender(cfg, null, 'ops@corp.com'), null)
  assert.deepEqual(applySeatSender(cfg, 'sales@corp.com', undefined), { from: 'Sales@Corp.com' })
  assert.deepEqual(applySeatSender(cfg, 'sales@corp.com', 'SALES@corp.com'), { from: 'Sales@Corp.com' })
  assert.match(applySeatSender(cfg, 'sales@corp.com', 'ops@corp.com').error, /sends only from sales@corp.com/)
  assert.match(applySeatSender(cfg, 'new@corp.com', undefined).error, /no app password/)
})

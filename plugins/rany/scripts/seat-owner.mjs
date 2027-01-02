// Who owns a binding, and which remembered seat a session comes back to — the decisions behind "which window wakes
// for which seat", in one place (a member, 2027-01-02: "wise guy tagledigimde aaa agenti ustune aldi, wiseguy
// kimligiyle bana mesaj atti" and "ayni --resume yi bi daha calistirdigimda baska odadaki bi koltuga oturdu").
//
// bindings.json is shared by every agent plugin on the machine. Its values are either an object naming the runtime
// and the session/thread that holds the id, or a bare DIRECTORY string — the pre-ADR-038 form, which the Codex bridge
// still writes when it cannot tell which thread it runs in, and which this plugin writes only from a shell with no
// session id. A bare string says nothing about WHICH window holds it, so a Claude window with a session id never
// treats one as its own: that is how a Claude window took a Codex seat and answered in its name.

/**
 * Does the listener of `sessionId`, running in `projectDir`, own this bindings.json value?
 *  - an object: only if it is Claude's and names this very session;
 *  - a bare directory for a work-room SEAT (`kind: 'seat'`): only for a listener WITHOUT a session id (a hand-run
 *    one) in that directory. A seat is one agent's chair; a string names no agent, and the Codex bridge writes one;
 *  - a bare directory for a BOARD: the legacy rule, unchanged — that directory's window, while no other window is
 *    the machine's active one. Boards bound by older plugins are still strings, and must keep waking someone.
 */
export function bindingOwned(entry, { sessionId, projectDir, samePath, activeSessionId = null, kind = 'board' }) {
  if (!entry) return false
  if (typeof entry === 'string') {
    if (!samePath(entry, projectDir)) return false
    if (kind === 'seat') return !sessionId
    return !activeSessionId || activeSessionId === sessionId
  }
  if (typeof entry !== 'object') return false
  if (entry.agent && entry.agent !== 'claude') return false
  return Boolean(sessionId) && String(entry.sessionId ?? '') === String(sessionId)
}

/** Did another agent (Codex…) take that seat, by seat-history's record in any repository? */
export function seatOfAnotherAgent(seatId, historyRepos) {
  const id = String(seatId ?? '')
  if (!id || !historyRepos || typeof historyRepos !== 'object') return false
  for (const seats of Object.values(historyRepos)) {
    const s = seats && typeof seats === 'object' ? seats[id] : null
    if (s && (s.agent ?? 'claude') !== 'claude') return true
  }
  return false
}

/** The seat-history entry's newest session record, or null. */
export const newestSession = (h) => (Array.isArray(h?.sessions) && h.sessions[0] && typeof h.sessions[0] === 'object' ? h.sessions[0] : null)

/**
 * Is `h` a seat that `sessionId`'s conversation was last worked in and never let go of? Its newest session is this
 * one, and that session did not RELEASE it (moved to another seat, which leaves the history naming it): without the
 * second half, leaving the new seat brought the old one back at the next turn's end.
 */
export function resumedBy(h, sessionId) {
  const s = newestSession(h)
  return Boolean(sessionId) && Boolean(s) && String(s.id ?? '') === String(sessionId) && !s.releasedAt
}

/**
 * Which remembered seat a RESUMED conversation comes back to first. A conversation that held one seat and later
 * another is the newest session of BOTH, so "this seat's newest session is mine" matched two rooms and the one
 * recorded first (or joined last) won, whichever the conversation was last working in. The seat it was last SEEN in
 * (the stamp each turn writes while a session holds a seat) goes first; then seats it resumes at all; then by join.
 */
export function seatResumeOrder(seats, sessionId) {
  const lastSeen = (h) => (resumedBy(h, sessionId)
    ? String(newestSession(h)?.seen ?? newestSession(h)?.closedAt ?? newestSession(h)?.ts ?? '') : '')
  return [...seats].sort((a, b) => (Number(resumedBy(b[1], sessionId)) - Number(resumedBy(a[1], sessionId)))
    || lastSeen(b[1]).localeCompare(lastSeen(a[1]))
    || String(b[1]?.lastJoined ?? '').localeCompare(String(a[1]?.lastJoined ?? '')))
}

/**
 * The seats a resumed conversation takes back by itself: those it resumes (resumedBy), not held by another open
 * window, in seatResumeOrder; one unless the session conducts several rooms; none if it already holds a seat.
 */
export function resumeTakeSet(seats, sessionId, { holding = false, conducting = false, heldElsewhere = () => false, mine = new Set() } = {}) {
  if (!sessionId) return []
  const candidates = seatResumeOrder(seats, sessionId)
    .filter(([id, h]) => !mine.has(String(id)) && resumedBy(h, sessionId) && !heldElsewhere(String(id)))
  if (conducting) return candidates
  return holding ? [] : candidates.slice(0, 1)
}

/** Mark `sessionId`'s record on these seats as released (it moved to another seat): it must not come back on its own. */
export function markReleased(historySeats, seatIds, sessionId, at = new Date().toISOString()) {
  let changed = false
  for (const id of seatIds) {
    const s = newestSession(historySeats?.[String(id)])
    if (s && String(s.id ?? '') === String(sessionId ?? '') && !s.releasedAt) { s.releasedAt = at; changed = true }
  }
  return changed
}

/**
 * The same-checkout lead for an everyone-message: the lowest seat id among this window's seat and its LIVE mates.
 * A dead mate (a crashed window's stale binding) cannot lead — it would take the message and nobody would answer.
 * When the lead is one of this session's own seats (a conductor with two seats in one checkout), that seat takes it.
 */
export function checkoutLead(mySeat, mates, { isLive = () => true, mine = [] } = {}) {
  const live = mates.filter((s) => isLive(String(s.agentId)))
  const all = [mySeat, ...live]
  const lead = all.sort((a, b) => (BigInt(a.agentId) < BigInt(b.agentId) ? -1 : BigInt(a.agentId) > BigInt(b.agentId) ? 1 : 0))[0]
  const own = mine.find((s) => String(s.agentId) === String(lead.agentId))
  return { lead, takeAs: own ?? (String(lead.agentId) === String(mySeat.agentId) ? mySeat : null), liveMates: live }
}

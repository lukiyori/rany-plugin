// Conductor mode (ADR-133): ONE Claude Code session holds several work-room seats and hands each room's work to a
// background sub-agent of its own, so a room is never answered with another room's context. Pure helpers only —
// listen.mjs owns the files and the network; everything here is testable on plain objects.
//
// State lives in ~/.rany-plugin/conductor.json:
//   { sessions: { "<sessionId>": { since, agents: { "<seatId>": "<sub-agent id>" }, ledger: { "<seatId>": [{ at, text }] } } } }
// A session that is not listed is a normal one-seat session, exactly as before.

/** Seats one conductor may hold unless `seats.conductorMax` says otherwise. */
export const CONDUCTOR_MAX_DEFAULT = 6
/** Ledger lines kept per seat: the conductor's context is the ledger, so it stays small. */
export const LEDGER_KEEP = 5

/** The state object, whatever the file held (missing, broken, an older shape). */
export function normalizeState(raw) {
  const sessions = raw && typeof raw === 'object' && raw.sessions && typeof raw.sessions === 'object' ? raw.sessions : {}
  return { sessions }
}

export function isConductor(state, sid) {
  return !!(sid && normalizeState(state).sessions[sid])
}

/** Turn conductor mode on or off for one session. Returns a NEW state; `now` is injectable for tests. */
export function setConductor(state, sid, on, now = Date.now()) {
  const s = normalizeState(state)
  const sessions = { ...s.sessions }
  if (!sid) return { sessions }
  if (on) sessions[sid] = sessions[sid] ?? { since: now, agents: {}, ledger: {} }
  else delete sessions[sid]
  return { sessions }
}

/** The bound seats of one session (entries with `.room`), oldest first. */
export function sessionSeats(boards, sid) {
  return Object.entries(boards ?? {})
    .filter(([, e]) => e && typeof e === 'object' && e.room && e.sessionId === sid)
    .sort((a, b) => (a[1].ts ?? 0) - (b[1].ts ?? 0))
    .map(([id, e]) => ({ id, name: e.room?.name ?? id, channelId: e.room?.channelId ?? null, ts: e.ts ?? 0 }))
}

/**
 * Whether a conductor session may take one more seat. A seat it already holds is always fine (a rejoin of the
 * same seat); a new one is refused past the cap, so a conductor never silently grows into a dozen rooms.
 */
export function canAddSeat(boards, sid, seatId, max = CONDUCTOR_MAX_DEFAULT) {
  const held = sessionSeats(boards, sid)
  if (held.some((s) => s.id === String(seatId))) return true
  return held.length < Math.max(1, max)
}

/** `conductor off`: keep the most recently bound seat and drop the rest — what a normal bind does. */
export function seatsToReleaseOnOff(boards, sid) {
  const held = sessionSeats(boards, sid)
  return held.slice(0, -1)
}

/** The name the conductor gives the sub-agent of one seat. */
export const subAgentName = (seatId) => `room-${seatId}`

/** Where one seat's sub-agent works: its own checkout next to the repository (`<repo>/../.rany-wt/<seatId>`). */
export function worktreePath(repoDir, seatId, sep = '/') {
  const dir = String(repoDir).replace(/[\\/]+$/, '')
  const parent = dir.slice(0, Math.max(dir.lastIndexOf('/'), dir.lastIndexOf('\\')))
  return `${parent || dir}${sep}.rany-wt${sep}${seatId}`
}

/** The seat whose sub-agent checkout (`.rany-wt/<seatId>`) a tool call runs in: the hook's cwd first, else a path in
 *  the command. Null when neither names one — the caller then falls back to the session's first seat. */
export function seatOfWorktree(cwd, command = '') {
  const re = /[\\/]\.rany-wt[\\/]([0-9]+)(?![0-9])/
  return String(cwd ?? '').match(re)?.[1] ?? String(command ?? '').match(re)?.[1] ?? null
}

/** Remember which running sub-agent works one seat, so the next wake is sent to it instead of a new one. */
export function setSubAgent(state, sid, seatId, agentRef) {
  const s = setConductor(state, sid, true)
  const cur = s.sessions[sid]
  const agents = { ...(cur.agents ?? {}) }
  if (agentRef) agents[String(seatId)] = String(agentRef)
  else delete agents[String(seatId)]
  s.sessions[sid] = { ...cur, agents }
  return s
}

/** Add one ledger line for a seat (the sub-agent's "what I did / what I wait on"), keeping the last LEDGER_KEEP. */
export function addLedgerLine(state, sid, seatId, text, now = Date.now()) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 600)
  const s = setConductor(state, sid, true)
  if (!line) return s
  const cur = s.sessions[sid]
  const ledger = { ...(cur.ledger ?? {}) }
  ledger[String(seatId)] = [...(ledger[String(seatId)] ?? []), { at: now, text: line }].slice(-LEDGER_KEEP)
  s.sessions[sid] = { ...cur, ledger }
  return s
}

/** The conductor's overview: every seat it holds, its sub-agent, and the latest ledger lines. */
export function conductorSummary(state, boards, sid) {
  const cur = normalizeState(state).sessions[sid]
  const seats = sessionSeats(boards, sid)
  if (!cur) return 'RANY: this session is not a conductor (one seat per terminal). /rany-conduct on makes it one.'
  if (!seats.length) return 'RANY: conductor mode is ON, and this session holds no seat yet. /rany-join <link> adds one per room.'
  const lines = [`RANY: conductor of ${seats.length} room${seats.length === 1 ? '' : 's'}:`]
  for (const s of seats) {
    const agent = cur.agents?.[s.id]
    lines.push(`  • "${s.name}" (agentId ${s.id}, room ${s.channelId ?? '?'}) — sub-agent ${subAgentName(s.id)}${agent ? ` = ${agent}` : ' (not started)'}`)
    for (const l of (cur.ledger?.[s.id] ?? []).slice(-3)) lines.push(`      ${new Date(l.at).toISOString().slice(5, 16).replace('T', ' ')}  ${l.text}`)
  }
  return lines.join('\n')
}

/**
 * The wake a conductor session gets for ONE seat's event: what to do with it, then the event itself, fenced so the
 * main thread passes it on verbatim. The main thread never does the room's work — that is the whole point (the
 * one-seat rule existed because one context answering several rooms mixed them up).
 */
export function conductorWake({ seatId, seatName, channelId, agentRef, listen, event }) {
  const name = subAgentName(seatId)
  const brief = `node "${listen}" --brief ${seatId}`
  return [
    `RANY CONDUCTOR — this is for seat "${seatName}" (agentId ${seatId}) in work room ${channelId}. You conduct several`,
    `rooms from this terminal: do NOT do this room's work in the main thread, and do not call its room tools yourself.`,
    agentRef
      ? `1. Its sub-agent is running (${name} = ${agentRef}): SendMessage it the EVENT below, verbatim.`
      : `1. Start its sub-agent: run \`${brief}\` and start a background Agent (description "${name}", general-purpose)`
        + ` whose prompt is that brief followed by the EVENT below, verbatim.`,
    agentRef
      ? `   If SendMessage says it is gone, start a new one as in the brief: \`${brief}\`.`
      : `   Then record it: \`node "${listen}" --conduct-agent ${seatId} <the agent's id>\`, so the next wake goes to it.`,
    `2. When it reports back, record its ledger line: \`node "${listen}" --ledger ${seatId} "<its 1-3 line summary>"\`.`,
    `   If that line names another room's seat, SendMessage that room's sub-agent; never post for it yourself.`,
    `3. Tell the owner in this terminal only what the ledger says — one line per room.`,
    ``,
    `──── EVENT for ${name} ────`,
    event,
    `──── end of EVENT ────`,
  ].join('\n')
}

/** The rules a room sub-agent works by, appended to its brief. */
export function subAgentRules({ seatId, channelId, worktree, repoDir }) {
  return [
    ``,
    `CONDUCTOR RULES (ADR-133) — you are the sub-agent ${subAgentName(seatId)}: this ONE seat, this ONE room.`,
    `- Act only for agentId ${seatId} in channel ${channelId}. Every room tool call carries exactly those two ids.`,
    `- Work in your own checkout: ${worktree}. If it does not exist yet: \`git -C "${repoDir}" worktree add "${worktree}"\``,
    `  (a new branch from HEAD), then work and commit only there. Never edit files in ${repoDir} itself.`,
    `- Permission cards, approvals and the repo rules are exactly the seat's own (request_permission in THIS room).`,
    `- Finish every turn with a LEDGER line in your final reply, at most 3 lines: what you did, what you wait on`,
    `  (card ids), and anything another room must know. The conductor keeps only that line.`,
  ].join('\n')
}

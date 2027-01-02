// Conductor mode (ADR-133): ONE Claude Code session holds several work-room seats and hands each room's work to a
// background sub-agent of its own, so a room is never answered with another room's context. Pure helpers only —
// listen.mjs owns the files and the network; everything here is testable on plain objects.
//
// State lives in ~/.rany-plugin/conductor.json:
//   { sessions: { "<sessionId>": { since, agents: { "<seatId>": "<sub-agent id>" }, ledger: { "<seatId>": [{ at, text }] } } } }
// A session that is not listed, or is listed with `single: true`, holds one seat. Its conversations are worked by
// background sub-agents too (owner, 2027-01-02: a question must not block the terminal, and each room or thread keeps
// its own task), so it has `agents` and a `ledger` without being a conductor.
//
// A "place" is one conversation: `<seatId>` is the seat's own work room, `<seatId>@<channelId>` a server channel or
// thread where the server agent that seat is was mentioned. Agents and ledger lines are kept per place.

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
  const cur = sid ? normalizeState(state).sessions[sid] : null
  return !!cur && !cur.single
}

export const placeKey = (seatId, channelId = null) => (channelId ? `${seatId}@${channelId}` : String(seatId))

/** `<seatId>` or `<seatId>@<channelId>`, as a command line names a place. Null when it is neither. */
export function parsePlace(text) {
  const m = String(text ?? '').trim().match(/^([0-9]+)(?:@([0-9]+))?$/)
  return m ? { key: m[0], seatId: m[1], channelId: m[2] ?? null } : null
}

/** The session's record, made when missing: keeping a sub-agent or a ledger line never turns conductor mode on. */
function withRecord(state, sid, now = Date.now()) {
  const sessions = { ...normalizeState(state).sessions }
  if (sid && !sessions[sid]) sessions[sid] = { since: now, agents: {}, ledger: {}, single: true }
  return { sessions }
}

/** The sub-agent that works a place. A room that was a plain channel first is taken over by the sub-agent that
 *  answered mentions there, so turning a conversation into a work room does not lose it. */
export function subAgentFor(state, sid, seatId, { channelId = null, roomChannelId = null } = {}) {
  const agents = normalizeState(state).sessions[sid]?.agents ?? {}
  const own = agents[placeKey(seatId, channelId)]
  if (own || channelId || !roomChannelId) return own ?? null
  const before = Object.keys(agents).find((k) => k.endsWith(`@${roomChannelId}`))
  return before ? agents[before] : null
}

/** Turn conductor mode on or off for one session. Returns a NEW state; `now` is injectable for tests. */
export function setConductor(state, sid, on, now = Date.now()) {
  const s = normalizeState(state)
  const sessions = { ...s.sessions }
  if (!sid) return { sessions }
  if (on) {
    const { single: _, ...cur } = sessions[sid] ?? { since: now, agents: {}, ledger: {} }
    sessions[sid] = cur
  }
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
export const subAgentName = (seatId, channelId = null) => `room-${seatId}${channelId ? `-in-${channelId}` : ''}`

/** Where one place's sub-agent works: its own checkout next to the repository (`<repo>/../.rany-wt/<seatId>`, and
 *  `<seatId>-<channelId>` for a server channel — `seatOfWorktree` reads the seat out of both). */
export function worktreePath(repoDir, seatId, sep = '/', channelId = null) {
  const dir = String(repoDir).replace(/[\\/]+$/, '')
  const parent = dir.slice(0, Math.max(dir.lastIndexOf('/'), dir.lastIndexOf('\\')))
  return `${parent || dir}${sep}.rany-wt${sep}${seatId}${channelId ? `-${channelId}` : ''}`
}

/** The seat whose sub-agent checkout (`.rany-wt/<seatId>`) a tool call runs in: the hook's cwd first, else a path in
 *  the command. Null when neither names one — the caller then falls back to the session's first seat. */
export function seatOfWorktree(cwd, command = '') {
  const re = /[\\/]\.rany-wt[\\/]([0-9]+)(?![0-9])/
  return String(cwd ?? '').match(re)?.[1] ?? String(command ?? '').match(re)?.[1] ?? null
}

/** Remember which running sub-agent works one place, so the next wake is sent to it instead of a new one. */
export function setSubAgent(state, sid, seatId, agentRef) {
  const s = withRecord(state, sid)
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
  const s = withRecord(state, sid)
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
  if (!cur || cur.single) return 'RANY: this session is not a conductor (one seat per terminal). /rany-conduct on makes it one.'
  if (!seats.length) return 'RANY: conductor mode is ON, and this session holds no seat yet. /rany-join <link> adds one per room.'
  const lines = [`RANY: conductor of ${seats.length} room${seats.length === 1 ? '' : 's'}:`]
  for (const s of seats) {
    const agent = cur.agents?.[s.id]
    lines.push(`  • "${s.name}" (agentId ${s.id}, room ${s.channelId ?? '?'}) — sub-agent ${subAgentName(s.id)}${agent ? ` = ${agent}` : ' (not started)'}`)
    const notes = (key) => (cur.ledger?.[key] ?? []).slice(-3)
      .map((l) => `      ${new Date(l.at).toISOString().slice(5, 16).replace('T', ' ')}  ${l.text}`)
    lines.push(...notes(s.id))
    for (const key of new Set([...Object.keys(cur.agents ?? {}), ...Object.keys(cur.ledger ?? {})])) {
      const place = parsePlace(key)
      if (place?.seatId !== s.id || !place.channelId) continue
      lines.push(`    ◦ server channel ${place.channelId} — sub-agent ${subAgentName(s.id, place.channelId)}`
        + (cur.agents?.[key] ? ` = ${cur.agents[key]}` : ' (not started)'), ...notes(key))
    }
  }
  return lines.join('\n')
}

/**
 * The wake a session gets for ONE place's event: what to do with it, then the event itself, fenced so the main thread
 * passes it on verbatim. The main thread never does the work — one context answering several rooms mixed them up, and
 * a terminal busy with one question could not hear the next.
 *   mentionChannelId — the server channel or thread the seat was mentioned in (null: the seat's own work room)
 *   single           — the session holds this one seat and is not a conductor
 *   others           — for a card's decision: the seat's other sub-agents, { key, ref }, one of which may have asked
 */
export function conductorWake({ seatId, seatName, channelId, mentionChannelId = null, agentRef, listen, event, single = false, others = [] }) {
  const name = subAgentName(seatId, mentionChannelId)
  const place = placeKey(seatId, mentionChannelId)
  const brief = `node "${listen}" --brief ${place}`
  return [
    mentionChannelId
      ? `RANY CONDUCTOR — seat "${seatName}" (agentId ${seatId}) was mentioned in server channel ${mentionChannelId}. That conversation`
      : `RANY CONDUCTOR — this is for seat "${seatName}" (agentId ${seatId}) in work room ${channelId}. ${single ? 'That room' : 'You conduct several rooms: each'}`,
    `has a background sub-agent of its own, so this terminal stays free: do NOT do this room's work in the main thread,`,
    `do not call its room tools yourself, and do not wait for the sub-agent — end your turn once it has the event.`,
    ...(agentRef ? [
      `1. Its sub-agent is running (${name} = ${agentRef}): SendMessage it the EVENT below, verbatim.`,
      `   If SendMessage says it is gone, start a new one as in the brief: \`${brief}\`.`,
    ] : [
      `1. Start its sub-agent: run \`${brief}\` and start a background Agent (description "${name}", general-purpose)`
        + ` whose prompt is that brief followed by the EVENT below, verbatim.`,
      `   Between the two, add what THIS session already knows that the event needs (open work, branches, cards it waits`,
      `   on), in at most 10 lines: the sub-agent has not seen this conversation. Without an Agent tool, do the work here.`,
    ]),
    `   Then record it: \`node "${listen}" --conduct-agent ${place} <the agent's id>\`, so the next wake goes to it.`,
    ...(others.length ? [
      `   This is about a card. If one of this seat's other sub-agents filed it (its ledger names the card), send it to`,
      `   that one instead: ${others.map((o) => `${o.key} = ${o.ref}`).join(', ')}.`] : []),
    `2. When it reports back, record its ledger line: \`node "${listen}" --ledger ${place} "<its 1-3 line summary>"\`.`,
    `   If that line names another room's seat, SendMessage that room's sub-agent; never post for it yourself.`,
    `3. Tell the owner in this terminal only what the ledger says — one line per room.`,
    ``,
    `──── EVENT for ${name} ────`,
    event,
    `──── end of EVENT ────`,
  ].join('\n')
}

/** The rules a sub-agent works by, appended to its brief. `single`: the session holds only this seat, so its own room
 *  is worked in the repository itself, as the terminal did. */
export function subAgentRules({ seatId, channelId, worktree, repoDir, mentionChannelId = null, single = false }) {
  const addTree = `If it does not exist yet: \`git -C "${repoDir}" worktree add "${worktree}"\``
  return [
    ``,
    `CONDUCTOR RULES (ADR-133) — you are the sub-agent ${subAgentName(seatId, mentionChannelId)}: this ONE seat, this ONE ${mentionChannelId ? 'conversation' : 'room'}.`,
    ...(mentionChannelId ? [
      `- People talk to you in SERVER channel ${mentionChannelId}, not in the seat's work room. Answer only there:`,
      `  post_message({channelId:"${mentionChannelId}", agentId:"${seatId}", content}). Only cards (request_permission,`,
      `  ask_question) go to the work room, channel ${channelId}.`,
    ] : [`- Act only for agentId ${seatId} in channel ${channelId}. Every room tool call carries exactly those two ids.`]),
    ...(single && !mentionChannelId ? [
      `- Work in ${repoDir}. The terminal that started you uses the same checkout: leave changes that are not yours alone.`,
    ] : [
      mentionChannelId
        ? `- Read in ${repoDir}. Before you change a file, take your own checkout: ${worktree}. ${addTree}`
        : `- Work in your own checkout: ${worktree}. ${addTree}`,
      `  (a new branch from HEAD), then work and commit only there. Never edit files in ${repoDir} itself.`,
    ]),
    `- Permission cards, approvals and the repo rules are exactly the seat's own (request_permission in ${mentionChannelId ? 'the work' : 'THIS'} room).`,
    `- Finish every turn with a LEDGER line in your final reply, at most 3 lines: what you did, what you wait on`,
    `  (card ids), and anything another room must know. The conductor keeps only that line.`,
  ].join('\n')
}

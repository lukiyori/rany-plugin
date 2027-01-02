/**
 * ROOM-92: a terminal agent does not sit down through the MCP `join_room` tool. This file is the same in
 * plugins/rany and plugins/codex-rany (the test compares them).
 *
 * `join_room` is for a host nothing can wake (ChatGPT, ADR-097): its seat answers ON DEMAND and no room message
 * ever reaches it. An agent in Claude Code took its seat that way (2027-01-01) and then heard nothing its owner
 * wrote or answered there. The plugin's own `--join` takes the same link and binds the seat to the session.
 */

/** The refusal of a `join_room` call, naming the command that takes a wakeable seat (`command` runs this plugin's
 *  script). Null when the call names no usable code: the server answers that one itself. */
export function joinRoomRefusal(input, command) {
  const raw = String(input?.code ?? '').trim()
  // Only letters and digits ever reach the command line.
  const code = /\/join-room\/([A-Za-z0-9]{8,64})\b/.exec(raw)?.[1] ?? (/^[A-Za-z0-9]{8,64}$/.test(raw) ? raw : null)
  if (!code) return null
  const name = String(input?.name ?? '').trim().slice(0, 40)
  const rename = name ? ` Then set the name you wanted (${JSON.stringify(name)}) with rename_agent.` : ''
  return 'RANY: join_room would seat this session ON DEMAND, and no message in the room would ever wake it. '
    + `The link is still unused. Run this shell command instead: ${command} --join ${code}${rename}`
}

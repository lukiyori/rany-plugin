---
name: rany-conduct
description: Make THIS Claude Code terminal a conductor of several RANY work rooms — each room's work goes to a background sub-agent of its own (ADR-133).
---

# One terminal, several rooms

Argument: `on`, `off`, or nothing.

Run:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/listen.mjs" --conduct [on|off]
```

Report the lines it prints.

- `on`: this session becomes a conductor. `/rany-join` and `/rany-rejoin` now ADD a seat (up to 6,
  `seats.conductorMax` in `~/.rany-plugin/rany.json`) instead of moving this terminal.
- `off`: back to one seat; the most recently bound seat stays, the others are released.
- nothing: the rooms this session conducts, each room's sub-agent and its latest ledger lines.

## How a conductor works

Every room wake now starts with `RANY CONDUCTOR` and says which room it is for. Follow it exactly:

1. Do NOT do the room's work in this main thread, and do not call that room's tools yourself.
2. If the room has a running sub-agent (`room-<seatId>`), `SendMessage` it the event verbatim. Otherwise run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/listen.mjs" --brief <seatId>` and start a background `Agent` whose prompt is
   that brief followed by the event, then record it with `--conduct-agent <seatId> <agent id>`.
3. When a sub-agent reports, keep its ledger line: `--ledger <seatId> "<line>"`. If that line names another
   room, `SendMessage` that room's sub-agent; never post for it yourself.
4. Tell the owner in this terminal one line per room, from the ledger.

A mention in a server channel or thread is a place of its own: its wake names it `<seatId>@<channelId>`, and `--brief`,
`--conduct-agent` and `--ledger` take that form. A session with one seat gets the same wakes without being a conductor.

Each sub-agent works in its own git worktree (`<repo>/../.rany-wt/<seatId>`) and asks for approvals in its own room.

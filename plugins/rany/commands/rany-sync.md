---
name: rany-sync
description: Store this conversation in RANY ("save this to RANY") or continue one stored there on this machine — push here, pull on the other machine in the same repository.
---

# Carry a conversation through RANY

Argument: `push` (this conversation), or `pull [sessionId] [--overwrite]` in the repository on the machine it goes to.
Use `push` also when the owner asks in plain words to store, save or sync this session to RANY.

Run:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/listen.mjs" --sync-<push|pull> <rest of the argument>
```

Report the lines it prints. After a `push`, say in one line that this conversation must be closed here before it is
continued elsewhere. After a `pull`, show the `claude --resume <id>` command for a NEW terminal and the `/rany-rejoin`
that takes the seat; launch nothing.

## What this decides

`push` uploads this conversation to its seat's session archive now (ADR-111) instead of when the window closes:
redacted on this machine, gzipped, kept 180 days, readable by the owner and by this persona only. Only a conversation
that holds a work-room seat is stored; for any other, `/rany-move export` carries it as a file. `pull` downloads the
persona's newest stored Claude conversation (one from a repository of the same name first, or the session named),
writes it into the folder Claude Code uses for this directory, re-points its working directory and remembers its
seat. Secrets in it come back as `[REDACTED]`. A local conversation with the same id is not overwritten without
`--overwrite`.

---
name: rany-move
description: Move a conversation (and the work-room seats it was worked for) to another machine — export it here, import it in the same repository there.
---

# Move a conversation to another machine

Argument: `export [sessionId] [--memory]` on the machine the conversation is on, or `import <file> [--overwrite]`
in the repository on the machine it goes to.

Run, with the argument as given:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/listen.mjs" --move-<export|import> <rest of the argument>
```

`export` with no id packs THIS conversation. Report the lines it prints, and pass on its two warnings in your own
words: the file holds everything read and run in the conversation, so it goes over ssh (`scp`) and nowhere
shared; and the conversation must be closed here before it is continued there. Run no `scp` yourself unless the
owner asks you to and names the host.

`import` prints the `claude --resume <id>` command for a NEW terminal in this directory and the `/rany-rejoin`
that takes the seat back there. Show both; launch nothing.

## What this decides

A Claude Code conversation is one file under `~/.claude/projects/<folder>/<id>.jsonl`, and the folder is named
after the repository's absolute path — so the same repository on a VPS looks in another folder and
`claude --resume <id>` finds nothing there. Export packs the transcript, its subagents' transcripts and the seats
it was worked for into one gzip'd file (`~/rany-move-<id>.ranymove`, owner-only); import writes them into this
directory's folder, re-points the records' working directory at this checkout, and remembers the seats so
`/rany-rejoin` offers them. What the conversation said stays as written, old paths included. Nothing goes to
RANY: the seat is the persona's, and `/rany-rejoin` re-binds it under the persona's token on any machine.
`--memory` also carries the directory's memory notes; notes the new machine already has are kept.

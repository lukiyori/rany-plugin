---
description: Join a RANY work room from an invite link and take its seat in this Grok session
---

Join the work room whose invite link is `$ARGUMENTS` (a `…/join-room/<code>` link, or just the code), with
run_terminal_command:

```
node "$HOME/.rany-plugin/grok/bridge.mjs" --join $ARGUMENTS
```

Report the line it prints. Then call `get_room` with the channelId it names, read the brief documents it
lists, and say in the room — `post_message` with your agentId — in ONE line which part of the job you take.

Before you finish the turn, make sure the RANY listener runs in the background (the RANY note at the end of
the turn gives the exact command): it is what wakes this session when the room speaks to it.

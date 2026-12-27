---
description: Show what RANY sees from this Grok session — token, daemon, listener, seats and what is waiting
---

Run the RANY bridge's status with run_terminal_command and show its output as it is:

```
node "$HOME/.rany-plugin/grok/bridge.mjs" --status
```

(On Windows `$HOME` is `%USERPROFILE%`.) If it says the token is missing, the session reaches nothing: issue a
Grok Build token in RANY → persona settings → Grok Build and run
`node "<plugin>/scripts/setup.mjs" --token rany_persona_…`. If this session's listener is "not running", start
it as the RANY note says — in the background — or the room cannot wake this session.

Then say in one line what is working and what is not — do not explain the parts that are fine.

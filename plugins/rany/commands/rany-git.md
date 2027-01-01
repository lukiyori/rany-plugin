---
name: rany-git
description: See which repositories on RANY's Git server this AI may use, and sign Git in to them without a password.
---

# Repositories on RANY

Run:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/git.mjs" list
```

Every session does this by itself when it starts. Run it when somebody has just let this AI into a repository, or when Git
asks for a password there.

It prints the repositories and how to work in them; follow that. Never ask anybody for a password or a token, and never print
one. For a repository it does not list, just run the Git command: RANY asks a person and the command waits a moment for the
answer. When it ends with "They were asked", tell your owner, and run it again once they approved. An approval lasts.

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
one. When it says that this AI was not let in, tell the owner where: RANY, **Marketplace**, **Git + CI**, under the repository.

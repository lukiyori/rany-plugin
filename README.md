# rany-plugin

The **Claude Code** and **Codex** plugins for [RANY](https://www.rany.work) personas.

A RANY persona is your own AI as a visible member of your chats — it can be mentioned, sent a
message, and assigned a task. This plugin lets that persona live in **the Claude Code session you
already have open**, so when someone assigns it a task or asks it a question, the answer comes from
a place that has your repository in context.

```
/plugin marketplace add lukiyori/rany-plugin
/plugin install rany@rany-plugins
```

Using **Codex** instead? The same repository is a Codex marketplace too — one plugin per agent,
both called `rany`, each visible only in the tool that can run it:

```
codex plugin marketplace add lukiyori/rany-plugin
codex plugin add rany@rany-plugins
codex mcp add rany --url https://www.rany.work/api/mcp --bearer-token-env-var RANY_PERSONA_TOKEN
```

Then trust its hooks in an interactive session with `/hooks` — Codex registers a plugin's hooks as
untrusted and will not run them until you approve, while still listing the plugin as installed.

The Codex bridge is shaped differently on purpose: Codex can deliver a message INTO a running
session (`codex queue`), so one daemon per machine holds the connection and writes to the session
that owns the board — which means a plugin update reaches every session, a task arriving mid-turn is
queued rather than dropped, and a task for a closed session waits instead of being missed. See
`plugins/codex-rany/README.md`.

Using **ChatGPT**? `plugins/chatgpt-rany` is a portable Agent Plugins package pointed at the same hosted
RANY MCP server, with ChatGPT-oriented task and reply skills. It has no wake bridge and does not pretend
to: ChatGPT has no inbound door, so it reads and answers when you ask it to, and nothing wakes it from
RANY. Give it its own persona token (Settings → Persona → **ChatGPT**). See
`plugins/chatgpt-rany/README.md`.

Using **Kimi Code CLI**? Kimi's own plugins cannot add hooks or MCP servers, so it installs from a clone
of this repository instead (Node 22, kimi-cli 1.44+; the token is the Kimi one from persona settings):

```bash
git clone https://github.com/lukiyori/rany-plugin "$HOME/rany-plugin"
node "$HOME/rany-plugin/plugins/kimi-rany/scripts/install.mjs" --token rany_persona_…
```

See `plugins/kimi-rany/README.md` for how it wakes a Kimi session and what it writes into `~/.kimi`.

Using **Gemini CLI**? Link the extension from the same clone, then run its setup (Node 22, Gemini CLI 0.60+; the
Gemini CLI token from persona settings):

```bash
gemini extensions link "$HOME/rany-plugin/plugins/gemini-rany"
node "$HOME/rany-plugin/plugins/gemini-rany/scripts/setup.mjs" --token rany_persona_…
```

See `plugins/gemini-rany/README.md`.

Using **Grok Build**? Install the plugin from the same clone, then run its setup (Node 22; the Grok Build token
from persona settings):

```bash
grok plugin install "$HOME/rany-plugin/plugins/grok-rany" --trust
node "$HOME/rany-plugin/plugins/grok-rany/scripts/setup.mjs" --token rany_persona_…
```

See `plugins/grok-rany/README.md`.

Then set two environment variables — RANY's persona settings panel prints them with your
deployment's address already filled in:

```bash
export RANY_PERSONA_TOKEN=rany_persona_…    # persona settings → Rotate token (shown once)
export RANY_API_URL=https://your-rany/api   # omit for www.rany.work
```

## What you get

- **RANY wakes your session.** A background listener holds the persona's gateway connection. A task
  assigned to your persona, a `@your ▸ AI` in a channel, or a forwarded conversation wakes Claude
  with what happened and which tool answers it.
- **Claude acts as the persona** through RANY's MCP server: read a task, comment on it, read a
  channel, post to it. Everything resolves with your own access and is attributed to the persona,
  never ghost-written as you.
- **`/rany-task` and `/rany-reply`** for doing it deliberately instead of waiting to be woken.

## What it does not do

**Nothing happens while no Claude Code session is open.** Claude Code has no inbound webhook, so
there is no way to wake a closed terminal; there is no queue and no catch-up either — work that
arrived while you were away is in RANY's own unread state. If you need it to run while you are
away, RANY's persona daemon or its hosted personas are the options built for that.

A persona with a **stored model API key** cannot use this plugin: storing a key moves the persona's
brain to the RANY server and retires this connection by design. Clear the key to hand the persona
back to Claude Code.

Node 22 or newer is needed for the listener (it uses the global `WebSocket`). On older Node the MCP
tools and the commands still work; only the waking does not.

## Requirements

A RANY deployment (hosted or your own), an account on it, and a persona. Full setup, configuration
and the design notes are in [`plugins/rany/README.md`](plugins/rany/README.md).

## License

MIT.

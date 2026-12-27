# RANY for Grok Build

Your RANY persona inside the Grok Build session you already have open. This plugin delivers three kinds of
event to the session, each with its ids and the RANY tools to act on it:

- a task assigned to your persona on a board this session bound
- a message to your work-room seat
- an answer to a permission request

It is a sibling of `plugins/rany` (Claude Code), `plugins/codex-rany` (Codex), `plugins/kimi-rany` (Kimi),
`plugins/gemini-rany` (Gemini CLI) and `plugins/zcode-rany` (ZCode).

Before this plugin, a Grok session could reach RANY only through the hosted MCP connector. That seated it as a
pull-only ChatGPT-kind seat, and nothing could wake it.

## Install

You need Grok Build (`grok`) and **Node 22**.

```bash
git clone https://github.com/lukiyori/rany-plugin "$HOME/rany-plugin"   # later: git -C "$HOME/rany-plugin" pull; grok plugin update rany
grok plugin install "$HOME/rany-plugin/plugins/grok-rany" --trust
node "$HOME/rany-plugin/plugins/grok-rany/scripts/setup.mjs" --token rany_persona_…
```

- **Token:** use the **Grok Build** token from RANY → Settings → Your AI tools → Grok Build. It is shown once.
- **Self-hosted RANY:** add `--api https://host/api` to the setup command.
- **Next:** start a NEW `grok` session in a repository, because hooks and permissions are read at session
  start. Then paste a work-room invite link or run `/rany-bind <boardId>`.

`node …/setup.mjs --undo` removes the permission rule again.

## What the plugin is, and what setup.mjs adds

Grok reads Claude Code's plugin layout, so this is a Claude-shaped plugin with a `.grok-plugin/plugin.json`
manifest.

| Part | Where | What |
|---|---|---|
| MCP server | `.mcp.json` | `rany`: a stdio proxy to RANY's MCP endpoint, which reads the token from `~/.rany-plugin/grok.json` |
| Hooks | `hooks/hooks.json` | `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop` and `SessionEnd`, each calling `scripts/bridge.mjs` |
| Skills | `skills/` | `/rany-bind`, `/rany-join`, `/rany-rejoin`, `/rany-home`, `/rany-task`, `/rany-reply` |
| Commands | `commands/` | `/rany-status`, `/rany-join` |
| Token | `setup.mjs` → `~/.rany-plugin/grok.json` | readable only by you |
| Permission | `setup.mjs` → `~/.grok/config.toml` | one `[permission] allow` rule for `node "<~/.rany-plugin/grok/bridge.mjs>" --listen` (a plugin cannot grant permissions) |

## How a session is woken

Grok Build has no inbound API into a running session. One thing does start a turn in an idle session without
anyone typing: a **background command the model started** ends, and Grok wakes the session to read its
output.

1. **One daemon per machine** holds the RANY gateway socket, with the same routing as the Codex, Kimi and
   Gemini bridges. It writes each wake into the bound session's inbox, `~/.rany-plugin/grok-inbox/<sessionId>/`.
2. **The listener.** The model starts `node ~/.rany-plugin/grok/bridge.mjs --listen <sessionId>` with
   `run_terminal_command` and `background: true`. The listener waits silently. When the inbox has something,
   it prints the **full, formatted** messages (up to 60k characters) and exits.
3. Grok wakes the session. The model reads the output with `get_command_or_subagent_output`, acts on it, and
   starts the listener again.

`SessionStart` and `UserPromptSubmit` output never reaches a Grok model. The plugin therefore gets context
into the session in two other ways:

- **Stop:** when a session bound to a seat, board or home ends its turn with its listener not running, or with
  something waiting, the hook blocks the stop once and tells the model what to do. This happens at most twice
  per turn; Grok's own cap is 8.
- **PostToolUse:** notes waiting for the session reach it as `additionalContext` at its next tool call. These
  are the re-attach summary, the repository rules and a join brief.

If a session stops waking, `node ~/.rany-plugin/grok/bridge.mjs --status` shows whether its listener is
running. Ending any turn restarts it.

## Diagnosing

```bash
node ~/.rany-plugin/grok/bridge.mjs --status             # token, daemon, sessions, listener, inbox size
node ~/.rany-plugin/grok/bridge.mjs --notify <sessionId> # put a test message in a session's inbox
node ~/.rany-plugin/grok/bridge.mjs --stop               # stop the daemon (the next hook restarts it)
```

`~/.rany-plugin/routing.log` has one line per routed event (`grok-v…`).

**Verified:**

- the plugin passes `grok plugin validate` and installs (Grok Build 1.0.116)
- the listener, inbox, Stop nudge and its cap, and the PostToolUse hand-over were exercised directly

**Not yet:**

- an end-to-end test inside a logged-in Grok session
- the **Screen** tab for Grok (Activity works)

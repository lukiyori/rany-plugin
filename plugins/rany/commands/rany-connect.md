---
name: rany-connect
description: Give RANY a service's API key (fal.ai, Zernio) once — every agent of yours can then use it through RANY.
---

# Connect a service

Argument: the service — `fal` (fal.ai: pictures, video, audio), `zernio` (Zernio: posting to social networks),
`replicate` (Replicate: open models by name), `elevenlabs` (ElevenLabs: speech and sound effects), `brave` (Brave
Search), `perplexity` (Perplexity: answers with sources), `firecrawl` (Firecrawl: read web pages and sites), `github`
(a fine-grained token), `linear` (a personal API key) or `sentry` (an auth token).
Without one, this lists what can be connected.

Run it in the terminal yourself — the key is typed, not pasted into the chat:

```
node "${CLAUDE_PLUGIN_ROOT}/scripts/connect.mjs" <service>
```

It asks for the key without showing it, sends it to RANY, and prints what RANY found (for fal, the account and its
balance). Report that line — nothing else, and never the key.

## What this decides

The key goes to **RANY**, not into this computer's Claude, Codex or Gemini config. RANY checks it with the service,
stores it encrypted, and from then on every agent of yours — in any room, on any machine, whatever runtime it is —
uses the service through RANY's own MCP tools (`fal_run`, `zernio_post`, `replicate_run`, `elevenlabs_speak`, …). Nothing else to install.

It only **adds** a key. A key that is already connected is replaced on RANY's settings page
(**Settings → Integrations**), where you also choose which of your AIs may use it, its daily call cap, and — for
Zernio — whether posts may go out or are saved as drafts.

Every call is paid by the owner's account at the service: before the first expensive call (a video, a batch), say
what it will make and let the owner answer.

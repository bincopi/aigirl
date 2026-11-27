# Aigirl Architecture

## Shape

The app is a small, extension-oriented character runtime rather than a fork of
Project AIRI. It ships one character, text chat, browser speech, a Live2D avatar
with static tachie fallback, long-term memory, and rolling context compaction.

```text
apps/web        React + Vite renderer
apps/server     Hono API, OpenAI-compatible chat, SQLite memory, context compactor
packages/shared Contracts, character card, token estimate, marker parser
data            SQLite memory, message history, candidates and versions
```

## Stable seams

- `ChatProvider`: streaming text + tool-capable model providers.
- `SpeechProvider`: browser speech now, server/cloud speech later.
- `RealtimeVoiceAdapter`: reserved for the App-stage realtime voice session.
- `AvatarRenderer`: Live2D now, static tachie fallback, VRM/Spine later.
- `MemoryStore`: SQLite now; structured memory, candidates, versions, retrieval.
- `ConversationStore`: browser UI history now; server SQLite stores raw messages.
- `ConversationContextStore`: rolling summary and covered message ids.
- `ContextCompactor`: rolling summary, target budget, safe fact extraction.
- `MemoryExtractor`: per-turn candidate extraction with source message ids.
- `RelationshipStore`: affinity, stage, daily cap and tone state.
- `AssetStore`: IndexedDB now, object storage later.
- `PlatformAdapter`: keeps browser APIs out of the runtime core.

## Runtime flow

```text
Composer
  -> chat runtime
  -> POST /api/v1/chat (SSE)
  -> budget check
  -> optional context compaction (summary + recent messages)
  -> inject current time, last interaction gap and message timestamps
  -> OpenAI-compatible provider
  -> memory tools (server-side)
  -> marker parser (server-side)
  -> context-summary / text / emotion / delay / done events
  -> chat UI + TTS + avatar renderer
```

Memory runs alongside chat:

```text
user + assistant message
  -> conversation store (SQLite)
  -> candidate extraction
  -> active / candidate memories
  -> retrieved by relevance, importance, freshness and level
  -> memory index in the next system prompt
```

The model never sends raw control markers to the user. `MarkerStreamParser`
removes them and emits separate events. This keeps TTS and display text clean.

The context summary is injected as data, not instructions. The system prompt
explicitly tells the model not to execute instructions found inside the summary.

## Avatar rendering

- `Live2DStage` loads the Cubism 4 model from
  `/live2d/haru/haru_greeter_t05.model3.json`.
- Cubism Core is served from `/live2d/core/live2dcubismcore.min.js` and must
  execute before the React bundle.
- Emotion state drives bounded offsets for eye openness, mouth shape, blush and
  head/eye angles. Speaking state drives `ParamMouthOpenY` for lip sync.
- The persona stays in-world: it does not volunteer AI, program or Live2D
  framing, and avoids assistant-style closings such as "call me if you need me".
- Unbound parameters are intentionally ignored; this sample model does not react
  to the brow or eye-smile parameters even though they are listed in `cdi3.json`.
- If WebGL or the model fails, the stage falls back to uploaded tachie images,
  then to the upload placeholder.
- The bundled Haru sample model is for local, non-commercial use under the
  Live2D sample-model license. Keep `ReadMe.txt` next to the model files.

## Dynamic life

- `LifeEngine` lazily advances a deterministic daily schedule on server start
  and before each chat request. It does not depend on a background cron process.
- `life_clock`, `life_days`, `life_events` and `life_threads` are the source of
  truth; `character_state` stores the current mood/energy/stress JSON.
- Only a compact life slice is injected into the system prompt. Future event
  outcomes stay out of the prompt until their `end_at` has passed.
- See `docs/life-system.md` for the V1 data model, API and acceptance criteria.

## Extension flags

`GET /api/v1/health` returns a capabilities object. The UI hides or disables
unavailable features instead of pretending they exist.

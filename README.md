# dsh-turn-agents-md

English | [简体中文](README.zh-CN.md)

DeepSeek Harness (DSH) Host-only plugin. At the start of **every turn** it reads
the user's own `AGENTS.md` from disk and adds the full text as a sourced
`user`-role `<system-reminder>` right after the turn's input message.

Nothing personal is bundled: the repository contains no AGENTS.md content and no
local-account directory names or machine paths (the public GitHub repository
namespace in package metadata is the only account reference). Every user's file is read from their own
`$DSH_HOME/AGENTS.md` (or `~/.dsh/AGENTS.md` when `DSH_HOME` is unset). The file
is read again on every turn, so editing it takes effect on the next turn.

## Why this plugin exists

DSH `systemPrompt.section()` only commits system text when it is **new or
changed**: a section callback runs on every step, but the same text is not
written as a new `system/message` again. The built-in
`dsh-agent-instructions` baseline is sent once per session. This plugin adds a
real per-turn reminder instead.

## What it does

On `agent/pre-step` (waterfall, `prepend: true`) it calls `next()`, then only
when `decision.kind === 'enter'`, `step === 1`, `!signal.aborted`, and
`decision.messages.length > 0`:

1. reads the configured file fresh (no mtime cache; bounded to `maxBytes` UTF-8
   bytes on a valid code-point boundary);
2. checks whether **this step's own batch** already carries a built-in
   `agent-instructions` message for the same user-global AGENTS.md with the
   complete current body (also accepted in the built-in frame's escaped form,
   where a literal `</system-reminder>` becomes `<\/system-reminder>`). That
   baseline/update message then is this turn's one full copy and the plugin adds
   nothing (this is how the first turn gets one copy, and how a
   post-compaction or changed-file baseline avoids a duplicate);
3. escapes any `</system-reminder>` in the body so it cannot close the frame;
4. adds one message with the same shape DSH's `createUserMessage()` builds
   (`role: "user"`, UUID `id`, deep-frozen content and source):

```json
{
  "role": "user",
  "content": [{ "type": "text", "text": "<system-reminder>\n…\n</system-reminder>" }],
  "source": { "kind": "turn-agents-md", "form": "instructions" }
}
```

5. inserts it after the last message claimed from the inbox (`payload.messages`),
   so it appears after the user's prompt and before runtime context.

It does **not** inject on later steps of the same turn, on request retries, on
steering, on `reject`, on an aborted proposal, or on an empty input batch (so it
can never turn a no-op step into a new model request).

It runs for every agent in the same DSH process, including subagents and
teammates: a spawned child's first step is also a turn start.

The message is a reminder, **not** a system-role prompt. `<system-reminder>` is
just text framing; it does not change the message role. It stays in the durable
session history, like the built-in `agent-instructions` baseline.

## Configuration

The bundle's `cordis.patch.yml`:

```yaml
- insert:
    - id: turn-agents-md
      name: dsh-turn-agents-md
      config:
        maxBytes: 65536
```

| field | default | meaning |
| --- | --- | --- |
| `file` | `$DSH_HOME/AGENTS.md`, else `~/.dsh/AGENTS.md` | File read each turn. `~`/`~/` expand to the home directory; other relative paths resolve from the process cwd. Set this to use any other instructions file. |
| `maxBytes` | `65536` | Cap on the raw file body in UTF-8 bytes. Truncation backs off to a valid code-point boundary and adds a one-line note inside the frame. |

Override in the profile (the config replaces the whole row config):

```yaml
- id: turn-agents-md
  config:
    file: "~/.dsh/AGENTS.md"   # optional; omit for the per-user default
    maxBytes: 65536
```

Missing, empty, unreadable or non-file paths are skipped silently (read errors
are warned once per attempt via the plugin logger); a turn never fails because
of this plugin.

## Single-copy behavior, coexistence and cost

- The built-in `dsh-agent-instructions` (present in the default `standard`
  preset) still handles project `AGENTS.md` chains and change updates. On the
  first turn of a session — and whenever it re-sends the user-global file after
  a change or compaction — its message already contains the whole current file.
  This plugin detects that in the same step's batch and yields, so that turn has
  only the built-in copy. On other turns it adds one `turn-agents-md` message.
  One new full reminder per turn; never a second copy in the same step.
- `dsh-model-agents-md` is a different source: it puts a copy into the system
  prompt. Disable or remove it if you want one reminder source; it is disabled
  in the author's profile. Without that, the system prompt keeps a second copy.
- Every reminder stays in durable history until compaction. With a file of `S`
  bytes, `N` turns leave about `N × S` bytes of accumulated reminders for later
  requests (the first turn may be the built-in baseline). Compaction can drop
  old copies; the next turn injects a fresh one. "One copy per turn" means one
  **newly added** full text, not that the whole context only ever holds one
  copy — earlier turns' reminders are still in the history.
- To make this plugin the only source even on the first turn, remove the
  `agent-instructions` entry from your agent preset. That also removes the
  built-in project AGENTS.md chain. The recommended setup keeps the preset and
  disables only `dsh-model-agents-md`.
- This plugin only re-injects the configured file and does not edit the user's
  AGENTS.md.

## Install / uninstall

From the DSH UI use **Plugins → Add plugin** with the repository address
`github:starkirby125918/dsh-turn-agents-md`, or add a local checkout directory.
From the API, `plugin_manager install_bundle` accepts this directory as the
target (or the repository address where supported).

To roll back: in the plugin manager disable or remove the `turn-agents-md` row
or the `dsh-turn-agents-md` bundle. The plugin keeps no files or state of its
own; disabling removes the listener immediately. Existing session history is
not rewritten.

## Files and tests

- `index.js` — plugin entry (`apply`; resolves the per-user default file and
  builds the sourced `user` message with Node built-ins only).
- `lib/core.js` — pure logic: config, per-user default path, bounded fresh read,
  escape, render, eligibility, insertion, pre-step handler factory.
- `test/core.test.js` — `node --test` unit tests (fake `next()` and fake message
  factory; not an in-DSH test). 19 tests cover fresh reads, UTF-8 truncation,
  escaping, eligibility, insertion, the built-in-baseline yield rules (including the closing-tag escaping
  boundary) and the entry wiring.
- `cordis.patch.yml`, `package.json`, `locale/{en,zh}.json`, `icon.svg`.

## Compatibility

- DSH `0.3.0-rc.4` (declared `engines.dsh: ^0.3.0-rc.4`).
- Node.js 22+.
- Host-only: no browser code and no UI page.
- Zero runtime dependencies: no imports from `@deepseek-ai/*` packages, so a
  linked bundle from any folder installs without peer-resolution problems.

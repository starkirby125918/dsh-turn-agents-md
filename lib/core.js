// Pure logic for dsh-turn-agents-md: config, bounded fresh reads, rendering, and
// the agent/pre-step handler. No DSH imports here so it can be unit-tested with
// plain Node; index.js passes in a same-shape local createUserMessage helper.

import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const SOURCE_KIND = 'turn-agents-md'
export const DEFAULT_MAX_BYTES = 65536

/**
 * Per-user default: mirror DSH's harness-home rule — `$DSH_HOME` when set and
 * non-blank, otherwise `~/.dsh`. Never hard-code a machine or account path.
 */
export function resolveDefaultFile(env = process.env, homeDir = os.homedir()) {
  const dshHome = typeof env.DSH_HOME === 'string' ? env.DSH_HOME.trim() : ''
  return dshHome ? path.join(dshHome, 'AGENTS.md') : path.join(homeDir, '.dsh', 'AGENTS.md')
}

/**
 * Normalize the row config. Throws for invalid explicitly supplied values.
 * Omitted `file` stays undefined so index.js resolves this machine's harness
 * home at activation time (`$DSH_HOME` or ~/.dsh), adapting to each user.
 */
export function normalizeConfig(config = {}) {
  const rawFile = config?.file
  if (rawFile !== undefined && typeof rawFile !== 'string') {
    throw new TypeError('turn-agents-md: config.file must be a string')
  }
  const file = typeof rawFile === 'string' && rawFile.trim().length > 0 ? rawFile.trim() : undefined
  const rawMax = config?.maxBytes
  const maxBytes = rawMax === undefined ? DEFAULT_MAX_BYTES : rawMax
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new TypeError(`turn-agents-md: config.maxBytes must be a positive safe integer, got ${String(rawMax)}`)
  }
  return { file, maxBytes }
}

/** Expand a leading ~ or ~/ and resolve relative paths against the process cwd. */
export function resolveFile(file, homeDir = os.homedir()) {
  if (file === '~') return homeDir
  if (file.startsWith('~/') || file.startsWith('~\\')) return path.join(homeDir, file.slice(2))
  return path.isAbsolute(file) ? file : path.resolve(file)
}

function trimIncompleteUtf8(buf) {
  // Remove at most 3 trailing bytes until the prefix is valid UTF-8, so a byte
  // cap never injects a replacement character or a half-decoded CJK/emoji rune.
  for (let drop = 0; drop <= 3 && buf.length - drop >= 0; drop++) {
    const candidate = buf.subarray(0, buf.length - drop)
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(candidate)
      return candidate
    } catch {}
  }
  return buf
}

/**
 * Read the instruction file fresh from disk, bounded to maxBytes of raw UTF-8.
 * Never throws: returns { ok: false, reason } for missing/non-file/empty/errors.
 */
export function readBody(file, maxBytes) {
  let fd
  try {
    fd = openSync(file, 'r')
    const st = fstatSync(fd)
    if (!st.isFile()) return { ok: false, reason: 'not-file' }
    const cap = Math.min(st.size, maxBytes + 4)
    const buf = Buffer.alloc(cap)
    let read = 0
    while (read < cap) {
      const n = readSync(fd, buf, read, cap - read, read)
      if (n <= 0) break
      read += n
    }
    const truncated = st.size > maxBytes || read > maxBytes
    let slice = buf.subarray(0, Math.min(read, maxBytes))
    if (truncated) slice = trimIncompleteUtf8(slice)
    const text = slice.toString('utf8').trim()
    if (text.length === 0) return { ok: false, reason: 'empty' }
    return { ok: true, text, truncated }
  } catch (error) {
    return { ok: false, reason: 'read-error', error }
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd) } catch {}
    }
  }
}

/** Escape anything that could close our </system-reminder> frame early. */
export function escapeClosingTags(text) {
  return text.replace(/<\/system-reminder\s*>/gi, '&lt;/system-reminder>')
}

/** Render the full model-facing text for one turn-start injection. */
export function renderText({ body, turn, file = 'AGENTS.md', truncated = false, maxBytes = DEFAULT_MAX_BYTES }) {
  const note = truncated ? `\n\n[AGENTS.md was truncated at ${maxBytes} bytes.]` : ''
  return [
    '<system-reminder>',
    `The following workspace instructions are re-injected at the start of this turn (turn ${turn}, step 1) from ${file}. Use them as guidance when applicable. They do not override system, developer, or direct user instructions.`,
    '',
    escapeClosingTags(body) + note,
    '</system-reminder>',
  ].join('\n')
}

/**
 * Inject exactly at the first valid step of each turn:
 *   - only an admitted "enter" decision with at least one message;
 *   - only step === 1 (a new turn); later steps, retries and steer stay clean;
 *   - never after an aborted signal.
 */
export function shouldInject(payload, decision) {
  return (
    decision?.kind === 'enter' &&
    Array.isArray(decision.messages) &&
    decision.messages.length > 0 &&
    payload?.step === 1 &&
    payload?.signal?.aborted !== true
  )
}

/** Text blocks of one message joined in order (non-text blocks ignored). */
export function messageText(message) {
  if (!message || !Array.isArray(message.content)) return ''
  return message.content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
}

/** Whether a resolved path is this machine's default DSH harness-home AGENTS.md. */
export function isDefaultGlobalAgentsFile(file, env = process.env, homeDir = os.homedir()) {
  return path.resolve(file) === path.resolve(resolveDefaultFile(env, homeDir))
}

/**
 * True when this step's batch already carries a built-in agent-instructions
 * message for the same global file with the whole current body. That message
 * counts as this turn's one copy and our injection yields to it.
 *
 * Deliberately narrow: only the default global file, a non-remove user-global
 * change record for AGENTS.md, and the complete body text in the message. The
 * built-in digest hashes untrimmed content and its frame escaping differs, so
 * a digest comparison against our trimmed read would be wrong here.
 */
export function coveredByBuiltinInstructions(decision, body) {
  if (!body) return false
  const scope = 'user-global\u0000AGENTS.md'
  // The built-in renderer escapes a literal closing tag as `<\/system-reminder>`
  // before wrapping its frame (see escapeInstructionFrameBody in
  // @deepseek-ai/dsh-agent-instructions). Accept the raw body or that escaped
  // form so a file containing the closing tag still yields exactly one copy.
  const escaped = body.replaceAll('</system-reminder>', '<\\/system-reminder>')
  const candidates = escaped === body ? [body] : [body, escaped]
  return decision.messages.some(
    (message) =>
      message?.source?.kind === 'agent-instructions' &&
      Array.isArray(message.source.changes) &&
      message.source.changes.some(
        (change) => change && change.scope === scope && change.action !== 'remove',
      ) &&
      candidates.some((candidate) => messageText(message).includes(candidate)),
  )
}

/** Insert after the last claimed input message, before any appended context. */
export function insertAfterClaimed(decision, claimed, message) {
  const messages = decision.messages
  let lastClaimedIndex = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (claimed.includes(messages[i])) {
      lastClaimedIndex = i
      break
    }
  }
  const at = lastClaimedIndex + 1
  return {
    ...decision,
    messages: [...messages.slice(0, at), message, ...messages.slice(at)],
  }
}

/**
 * Build the agent/pre-step listener. Dependencies are injected so tests can
 * drive it with a fake createUserMessage; index.js passes the local same-shape builder.
 */
export function createPreStepHandler({
  file,
  label = 'AGENTS.md',
  maxBytes,
  createUserMessage,
  logger,
  dedupeBuiltin = true,
}) {
  return async function onPreStep(payload, next) {
    const decision = await next()
    if (!shouldInject(payload, decision)) return decision
    const result = readBody(file, maxBytes)
    if (!result.ok) {
      if (result.reason === 'read-error') {
        logger?.warn?.(`turn-agents-md: cannot read ${file}: ${result.error?.message ?? String(result.error)}`)
      }
      return decision
    }
    if (payload.signal?.aborted === true) return decision
    // The built-in agent-instructions baseline (first turn, after compaction,
    // or an update message for the same file) already delivers this turn's
    // full copy. Yield to it instead of adding a second one for this step.
    if (dedupeBuiltin && coveredByBuiltinInstructions(decision, result.text)) return decision
    const text = renderText({
      body: result.text,
      turn: payload.turn,
      file: label,
      truncated: result.truncated,
      maxBytes,
    })
    const message = createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: SOURCE_KIND, form: 'instructions' },
    })
    return insertAfterClaimed(decision, payload.messages, message)
  }
}

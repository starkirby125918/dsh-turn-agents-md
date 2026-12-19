// dsh-turn-agents-md — re-inject the global AGENTS.md at the start of every turn.
// Host-only DSH plugin. It uses only Node built-ins so it installs cleanly from
// any local directory or public repository without extra runtime dependencies.
//
// Why not import @deepseek-ai/dsh-llm's createUserMessage? A linked bundle
// outside the profile cannot resolve DSH's internal packages (ERR_MODULE_NOT_FOUND
// on 0.3.0-rc.4). The message below has the same shape createUserMessage builds
// (role: user, UUID id, deep-frozen content and source).

import { randomUUID } from 'node:crypto'
import {
  createPreStepHandler,
  isDefaultGlobalAgentsFile,
  normalizeConfig,
  resolveDefaultFile,
  resolveFile,
} from './lib/core.js'

export const name = 'turn-agents-md'
export const inject = ['agents']

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return value
}

function createUserMessage(input) {
  return deepFreeze({ ...input, role: 'user', id: randomUUID() })
}

export function apply(ctx, config = {}) {
  const { file, maxBytes } = normalizeConfig(config)
  const dshHome = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  const resolved = file ? resolveFile(file) : resolveDefaultFile()
  const handler = createPreStepHandler({
    // No configured file → this machine's DSH harness-home AGENTS.md, so the
    // same bundle adapts to every user without baking in a personal path.
    file: resolved,
    label: file ?? (dshHome ? '$DSH_HOME/AGENTS.md' : '~/.dsh/AGENTS.md'),
    maxBytes,
    createUserMessage,
    logger: ctx.logger,
    // Only the default global file can be covered by the built-in user-global
    // baseline. A custom file (or project chain) always gets our own copy.
    dedupeBuiltin: isDefaultGlobalAgentsFile(resolved),
  })
  // prepend:true makes this the outermost pre-step listener: we await next()
  // (other plugins, baseline and runtime context), then add our message on the
  // way out, exactly once per admitted turn-start.
  ctx.on('agent/pre-step', handler, { prepend: true })
}

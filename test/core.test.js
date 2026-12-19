import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  DEFAULT_MAX_BYTES,
  SOURCE_KIND,
  coveredByBuiltinInstructions,
  createPreStepHandler,
  escapeClosingTags,
  insertAfterClaimed,
  isDefaultGlobalAgentsFile,
  normalizeConfig,
  readBody,
  renderText,
  resolveDefaultFile,
  resolveFile,
  shouldInject,
} from '../lib/core.js'

const tmp = mkdtempSync(path.join(tmpdir(), 'dsh-turn-agents-md-'))
process.on('exit', () => { try { rmSync(tmp, { recursive: true, force: true }) } catch {} })

function fileWith(name, content) {
  const p = path.join(tmp, name)
  writeFileSync(p, content, 'utf8')
  return p
}

test('normalizeConfig: omitted file stays unset so the host resolves the user home', () => {
  assert.deepEqual(normalizeConfig(), { file: undefined, maxBytes: DEFAULT_MAX_BYTES })
  assert.deepEqual(normalizeConfig({}), { file: undefined, maxBytes: DEFAULT_MAX_BYTES })
  assert.deepEqual(normalizeConfig({ file: '  C:/x/AGENTS.md ', maxBytes: 100 }), { file: 'C:/x/AGENTS.md', maxBytes: 100 })
  assert.deepEqual(normalizeConfig({ file: '   ' }), { file: undefined, maxBytes: DEFAULT_MAX_BYTES })
  for (const bad of [0, -1, 1.5, '100', null, NaN]) {
    assert.throws(() => normalizeConfig({ maxBytes: bad }), TypeError)
  }
  assert.throws(() => normalizeConfig({ file: 42 }), TypeError)
})

test('resolveDefaultFile: $DSH_HOME wins, else ~/.dsh — no baked-in user path', () => {
  assert.equal(resolveDefaultFile({ DSH_HOME: 'D:/custom home' }, '/home/u'), path.join('D:/custom home', 'AGENTS.md'))
  assert.equal(resolveDefaultFile({ DSH_HOME: '  ' }, '/home/u'), path.join('/home/u', '.dsh', 'AGENTS.md'))
  assert.equal(resolveDefaultFile({}, '/home/u'), path.join('/home/u', '.dsh', 'AGENTS.md'))
  assert.equal(resolveDefaultFile({ DSH_HOME: 'C:/x' }, '/home/v'), path.join('C:/x', 'AGENTS.md'))
})

test('resolveFile: ~, ~/, absolute, relative', () => {
  assert.equal(resolveFile('~', '/home/u'), '/home/u')
  assert.equal(resolveFile('~/.dsh/AGENTS.md', '/home/u'), path.join('/home/u', '.dsh/AGENTS.md'))
  assert.equal(resolveFile('C:/abs/AGENTS.md'), 'C:/abs/AGENTS.md')
  assert.equal(resolveFile('AGENTS.md'), path.resolve('AGENTS.md'))
})

test('readBody: fresh read, trim, missing/empty/dir', () => {
  const p = fileWith('basic.md', '\n  # Rules\n\n- always X\n\n')
  const a = readBody(p, 1024)
  assert.equal(a.ok, true)
  assert.equal(a.text, '# Rules\n\n- always X')
  assert.equal(a.truncated, false)
  writeFileSync(p, '# Rules v2')
  assert.equal(readBody(p, 1024).text, '# Rules v2')

  assert.deepEqual(readBody(path.join(tmp, 'nope.md'), 1024), { ok: false, reason: 'read-error', error: readBody(path.join(tmp, 'nope.md'), 1024).error })
  assert.equal(readBody(fileWith('empty.md', ' \n\t\n'), 1024).reason, 'empty')
  const d = path.join(tmp, 'adir'); mkdirSync(d); writeFileSync(path.join(d, 'x'), 'x')
  assert.equal(readBody(d, 1024).reason, 'not-file')
  assert.equal(readBody(path.join(d, 'x'), 1024).ok, true)
})

test('readBody: byte cap and UTF-8 boundary handling', () => {
  const ascii = fileWith('ascii.md', 'a'.repeat(100))
  const cut = readBody(ascii, 10)
  assert.equal(cut.ok, true)
  assert.equal(cut.text, 'a'.repeat(10))
  assert.equal(cut.truncated, true)
  assert.equal(readBody(ascii, 100).truncated, false)

  const cjk = '规则一二三四五😀尾'
  const p = fileWith('cjk.md', cjk)
  for (let cap = 1; cap <= Buffer.byteLength(cjk); cap++) {
    const r = readBody(p, cap)
    if (cap < 3) {
      // the first character is a 3-byte CJK rune: nothing complete fits yet
      assert.equal(r.ok, false)
      assert.equal(r.reason, 'empty')
      continue
    }
    assert.equal(r.ok, true, `cap ${cap}`)
    assert.equal(r.truncated, cap < Buffer.byteLength(cjk))
    assert.ok(!r.text.includes('\uFFFD'), `replacement char at cap ${cap}`)
    assert.ok(cjk.startsWith(r.text), `cap ${cap} → ${JSON.stringify(r.text)}`)
  }
})

test('escapeClosingTags: all closing variants become literal text', () => {
  assert.equal(escapeClosingTags('a </system-reminder> b'), 'a &lt;/system-reminder> b')
  assert.equal(escapeClosingTags('</SYSTEM-REMINDER >'), '&lt;/system-reminder>')
  assert.equal(escapeClosingTags('</system-reminder\n>'), '&lt;/system-reminder>')
  assert.equal(escapeClosingTags('</system-reminderx>'), '</system-reminderx>')
  assert.equal(escapeClosingTags('plain'), 'plain')
})

test('renderText: one complete frame with the body and a truncation note', () => {
  const t = renderText({ body: 'abc', turn: 3, file: '~/.dsh/AGENTS.md' })
  assert.equal(t.split('</system-reminder>').length - 1, 1)
  assert.match(t, /^<system-reminder>\n/)
  assert.ok(t.endsWith('\n</system-reminder>'))
  assert.match(t, /turn 3, step 1/)
  assert.match(t, /~\/\.dsh\/AGENTS\.md/)
  assert.ok(t.includes('\nabc\n'))
  const tr = renderText({ body: 'abc', turn: 1, truncated: true, maxBytes: 5 })
  assert.match(tr, /truncated at 5 bytes/)
})

test('shouldInject: only enter + step 1 + non-aborted + non-empty batch', () => {
  const ok = { kind: 'enter', messages: [{ id: 'u' }] }
  assert.equal(shouldInject({ step: 1, signal: { aborted: false } }, ok), true)
  assert.equal(shouldInject({ step: 2, signal: { aborted: false } }, ok), false)
  assert.equal(shouldInject({ step: 1, signal: { aborted: true } }, ok), false)
  assert.equal(shouldInject({ step: 1 }, { kind: 'reject' }), false)
  assert.equal(shouldInject({ step: 1 }, { kind: 'enter', messages: [] }), false)
  assert.equal(shouldInject({ step: 1 }, { kind: 'enter' }), false)
  assert.equal(shouldInject({ step: 1 }, null), false)
  assert.equal(shouldInject({ step: 1, signal: { aborted: false } }, { kind: 'enter', messages: [{}], startsRequestSeries: true }), true)
})

test('insertAfterClaimed: after the last claimed input, before appended context', () => {
  const u = { id: 'u' }, extra = { id: 'ctx' }, msg = { id: 'm' }
  const decision = { kind: 'enter', messages: [u, extra], startsRequestSeries: true }
  const out = insertAfterClaimed(decision, [u], msg)
  assert.deepEqual(out.messages, [u, msg, extra])
  assert.equal(out.startsRequestSeries, true)
  assert.deepEqual(decision.messages, [u, extra]) // input not mutated
  assert.equal(out.messages[1], msg)
  // claimed message already followed by something that is also claimed: use the last one
  const u2 = { id: 'u2' }
  const d2 = { kind: 'enter', messages: [u, extra, u2, extra] }
  assert.deepEqual(insertAfterClaimed(d2, [u, u2], msg).messages.map(m => m.id), ['u', 'ctx', 'u2', 'm', 'ctx'])
  // claimed not found (e.g. context-only batch) → at position 0
  assert.deepEqual(insertAfterClaimed({ kind: 'enter', messages: [extra] }, [], msg).messages.map(m => m.id), ['m', 'ctx'])
})

function makeRig({ file, maxBytes = 1024, logger, dedupeBuiltin = true } = {}) {
  let n = 0
  const calls = []
  const createUserMessage = (input) => {
    calls.push(input)
    const m = { id: `m${++n}`, role: 'user', ...input }
    return m
  }
  const handler = createPreStepHandler({
    file, label: '~/.dsh/AGENTS.md', maxBytes, createUserMessage, logger, dedupeBuiltin,
  })
  return { handler, calls }
}

function mkBuiltin(text, changes = [{ action: 'set', scope: 'user-global\u0000AGENTS.md', path: '~/.dsh/AGENTS.md', digest: 'd' }]) {
  return {
    id: 'builtin',
    role: 'user',
    content: [{ type: 'text', text: `<system-reminder>\nFor your guidance:\n\n${text}\n\n</system-reminder>` }],
    source: { kind: 'agent-instructions', form: 'instructions', baseline: true, changes },
  }
}

const mkUser = (id) => ({ id, role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } })
const mkCtx = () => ({ id: 'ctx', role: 'user', content: [{ type: 'text', text: 'ctx' }], source: { kind: 'runtime-context' } })

test('handler: one injection per turn at step 1, never at step 2', async () => {
  const file = fileWith('handler.md', '# Rules\n- rule one\n')
  const { handler, calls } = makeRig({ file })
  let injections = 0
  for (let turn = 1; turn <= 3; turn++) {
    for (let step = 1; step <= 3; step++) {
      const claimed = [mkUser(`u${turn}`)]
      const base = { kind: 'enter', messages: [...claimed, mkCtx()], startsRequestSeries: true }
      const out = await handler({ turn, step, messages: claimed, signal: { aborted: false } }, async () => base)
      const added = out.messages.filter(m => m.source?.kind === SOURCE_KIND)
      if (step === 1) {
        injections++
        assert.equal(added.length, 1)
        assert.equal(out.messages.indexOf(added[0]), 1) // after claimed user, before runtime context
        assert.equal(out.startsRequestSeries, true)
        assert.equal(added[0].role, 'user')
        assert.equal(added[0].source.form, 'instructions')
        assert.match(added[0].content[0].text, /rule one/)
        assert.equal(base.messages.length, 2) // base not mutated
      } else {
        assert.equal(added.length, 0)
      }
    }
  }
  assert.equal(injections, 3)
  assert.equal(calls.length, 3)
})

test('handler: reject, abort, empty batch and missing file stay no-ops', async () => {
  const file = fileWith('nofile.md', 'body')
  const rig = makeRig({ file })
  const claimed = [mkUser('u')]
  const reject = { kind: 'reject' }
  assert.equal(await rig.handler({ turn: 1, step: 1, messages: claimed, signal: { aborted: false } }, async () => reject), reject)
  const base = { kind: 'enter', messages: claimed }
  assert.equal(await rig.handler({ turn: 1, step: 1, messages: claimed, signal: { aborted: true } }, async () => base), base)
  const empty = { kind: 'enter', messages: [] }
  assert.equal(await rig.handler({ turn: 1, step: 1, messages: [], signal: { aborted: false } }, async () => empty), empty)
  assert.equal(rig.calls.length, 0)

  const missingRig = makeRig({ file: path.join(tmp, 'missing.md') })
  const out = await missingRig.handler({ turn: 1, step: 1, messages: claimed, signal: { aborted: false } }, async () => base)
  assert.equal(out, base)
  assert.equal(missingRig.calls.length, 0)
})

test('handler: huge file is capped; body cannot close the frame early', async () => {
  const p = fileWith('huge.md', 'x'.repeat(50) + '</system-reminder>' + 'y'.repeat(500))
  const { handler, calls } = makeRig({ file: p, maxBytes: 60 })
  const claimed = [mkUser('u')]
  const out = await handler({ turn: 1, step: 1, messages: claimed, signal: { aborted: false } }, async () => ({ kind: 'enter', messages: claimed }))
  const text = out.messages[1].content[0].text
  assert.ok(text.includes('[AGENTS.md was truncated at 60 bytes.]'))
  assert.equal(text.split('</system-reminder>').length - 1, 1)
  assert.equal(calls.length, 1)
  // the raw >60 byte payload never gets injected; indeed it was cut before the closing tag
  assert.ok(text.endsWith('\n</system-reminder>'))
  assert.ok(!text.includes('</system-reminder>\n'))
})

test('handler: fresh disk content lands in the next turn (hot read)', async () => {
  const p = fileWith('hot.md', 'VERSION-ONE')
  const { handler } = makeRig({ file: p })
  const claimed = [mkUser('u')]
  let out = await handler({ turn: 1, step: 1, messages: claimed, signal: { aborted: false } }, async () => ({ kind: 'enter', messages: claimed }))
  assert.match(out.messages[1].content[0].text, /VERSION-ONE/)
  writeFileSync(p, 'VERSION-TWO')
  out = await handler({ turn: 2, step: 1, messages: claimed, signal: { aborted: false } }, async () => ({ kind: 'enter', messages: claimed }))
  assert.match(out.messages[1].content[0].text, /VERSION-TWO/)
  assert.ok(!out.messages[1].content[0].text.includes('VERSION-ONE'))
})

test('handler: read error logs a warning but leaves the decision alone', async () => {
  const warnings = []
  const rig = makeRig({ file: path.join(tmp, 'missing2.md'), logger: { warn: (m) => warnings.push(m) } })
  const claimed = [mkUser('u')]
  const base = { kind: 'enter', messages: claimed }
  const out = await rig.handler({ turn: 1, step: 1, messages: claimed, signal: { aborted: false } }, async () => base)
  assert.equal(out, base)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /cannot read/)
})


test('entry: apply() wires the real handler and builds a proper frozen user message', async () => {
  const { apply } = await import('../index.js')
  const file = fileWith('entry.md', '# Entry rules')
  let listener
  const ctx = { logger: { warn() {} }, on(event, fn, opts) { listener = { event, fn, opts } } }
  apply(ctx, { file })
  assert.equal(listener.event, 'agent/pre-step')
  assert.deepEqual(listener.opts, { prepend: true })
  const claimed = [mkUser('u')]
  const base = { kind: 'enter', messages: [...claimed, mkCtx()], startsRequestSeries: true }
  const out = await listener.fn({ turn: 2, step: 1, messages: claimed, signal: { aborted: false } }, async () => base)
  const added = out.messages[1]
  assert.equal(out.messages.length, 3)
  assert.equal(added.role, 'user')
  assert.match(added.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  assert.deepEqual(added.source, { kind: SOURCE_KIND, form: 'instructions' })
  assert.match(added.content[0].text, /# Entry rules/)
  assert.equal(Object.isFrozen(added), true)
  assert.equal(Object.isFrozen(added.content[0]), true)
  assert.equal(out.startsRequestSeries, true)
  const again = await listener.fn({ turn: 2, step: 2, messages: claimed, signal: { aborted: false } }, async () => base)
  assert.equal(again.messages.length, 2)
})


test('handler: yields to the built-in agent-instructions baseline in the same batch', async () => {
  const body = '# G\n- global rule'
  const file = fileWith('global-yield.md', body)
  const { handler, calls } = makeRig({ file })
  const claimed = [mkUser('u')]
  const baseline = mkBuiltin(body)
  const base = { kind: 'enter', messages: [...claimed, baseline, mkCtx()], startsRequestSeries: true }
  const out = await handler({ turn: 1, step: 1, messages: claimed, signal: { aborted: false } }, async () => base)
  assert.equal(out, base) // unchanged: the built-in message already supplies this turn's copy
  assert.equal(calls.length, 0)
  // Next turn without a baseline in this batch: our plugin supplies the one copy.
  const next = { kind: 'enter', messages: [...claimed, mkCtx()], startsRequestSeries: true }
  const out2 = await handler({ turn: 2, step: 1, messages: claimed, signal: { aborted: false } }, async () => next)
  assert.equal(out2.messages.filter(m => m.source?.kind === SOURCE_KIND).length, 1)
  assert.equal(calls.length, 1)
})

test('builtin dedupe: narrow scope/action/content checks; custom files never yield', async () => {
  const body = '# G\n- global rule'
  const file = fileWith('global-narrow.md', body)
  const claimed = [mkUser('u')]
  const run = async (baseline, opts = {}) => {
    const rig = makeRig({ file, ...opts })
    const base = { kind: 'enter', messages: [...claimed, baseline, mkCtx()] }
    const out = await rig.handler({ turn: 1, step: 1, messages: claimed, signal: { aborted: false } }, async () => base)
    return { out, calls: rig.calls, base }
  }
  // project-scope baseline must not suppress our global injection
  let r = await run(mkBuiltin(body, [{ action: 'set', scope: 'project\u0000AGENTS.md', path: 'AGENTS.md' }]))
  assert.equal(r.out.messages.filter(m => m.source?.kind === SOURCE_KIND).length, 1)
  // a removal record cannot "cover" the file
  r = await run(mkBuiltin(body, [{ action: 'remove', scope: 'user-global\u0000AGENTS.md', path: '~/.dsh/AGENTS.md' }]))
  assert.equal(r.out.messages.filter(m => m.source?.kind === SOURCE_KIND).length, 1)
  // partial text (e.g. truncated baseline) is not enough
  r = await run(mkBuiltin(body.slice(0, 5)))
  assert.equal(r.out.messages.filter(m => m.source?.kind === SOURCE_KIND).length, 1)
  // missing changes metadata is not trusted
  r = await run({ ...mkBuiltin(body), source: { kind: 'agent-instructions', form: 'instructions' } })
  assert.equal(r.out.messages.filter(m => m.source?.kind === SOURCE_KIND).length, 1)
  // a custom configured file is never suppressed by the built-in global baseline
  r = await run(mkBuiltin(body), { dedupeBuiltin: false })
  assert.equal(r.out.messages.filter(m => m.source?.kind === SOURCE_KIND).length, 1)
  // the exact same message passes the pure predicate
  assert.equal(coveredByBuiltinInstructions({ messages: [mkBuiltin(body)] }, body), true)
  assert.equal(coveredByBuiltinInstructions({ messages: [mkBuiltin(body)] }, body + '!'), false)
})

test('isDefaultGlobalAgentsFile: only $DSH_HOME AGENTS.md or ~/.dsh/AGENTS.md counts', () => {
  const home = path.join('X:', 'home', 'u')
  const envHome = path.join('X:', 'dshhome')
  assert.equal(isDefaultGlobalAgentsFile(path.join(envHome, 'AGENTS.md'), { DSH_HOME: envHome }, home), true)
  assert.equal(isDefaultGlobalAgentsFile(path.join(envHome, 'other.md'), { DSH_HOME: envHome }, home), false)
  assert.equal(isDefaultGlobalAgentsFile(path.join(home, '.dsh', 'AGENTS.md'), {}, home), true)
  assert.equal(isDefaultGlobalAgentsFile(path.join(home, '.dsh', 'other.md'), {}, home), false)
})


test('builtin dedupe: a literal closing tag handled by the built-in frame still yields', async () => {
  const body = '# G\n</system-reminder>\n- rule after close'
  const file = fileWith('global-escape.md', body)
  const builtinBody = body.replaceAll('</system-reminder>', '<\\/system-reminder>')
  const baseline = mkBuiltin(builtinBody)
  assert.equal(coveredByBuiltinInstructions({ messages: [baseline] }, body), true)
  const rig = makeRig({ file })
  const claimed = [mkUser('u')]
  const base = { kind: 'enter', messages: [...claimed, baseline, mkCtx()] }
  const out = await rig.handler({ turn: 1, step: 1, messages: claimed, signal: { aborted: false } }, async () => base)
  assert.equal(out, base)
  assert.equal(rig.calls.length, 0)
  // without the built-in escaping, the raw body would not be covered by that rendered message
  assert.equal(coveredByBuiltinInstructions({ messages: [mkBuiltin(builtinBody.replaceAll('<\\/system-reminder>', '&lt;/system-reminder>'))] }, body), false)
})

import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * The copy ratchet (the web design port, WW3): what a ported pane says to the person reading it, in words that belong
 * to them. The rules are the tells the reference PR fixed by hand — a label that calls the server a Host, a label that
 * names an internal module or id, a shouted label, and a raw caught error rendered where a described one belongs.
 *
 * The guard reads only *static labels* — the text a module renders, never an id, an authored value (a thread title, a
 * question body) or protocol text (a command id, a tool name). Its scope starts with the surfaces this batch ports and
 * a shared status module that does not exist yet, listed here so it is counted from the day it lands, with no edit.
 *
 * The recorded debt is finite and only goes down: fix the label and lower its row in the same change, and a finding
 * added on top fails.
 */
type CopyRule = 'host-server' | 'internal-scaffolding' | 'all-caps' | 'raw-error'

/** Uppercase in every language: a label written in one of these is a label, not a shouted one. */
const acronyms = new Set([
  'AI',
  'API',
  'CLI',
  'CPU',
  'CSV',
  'DNS',
  'HTTP',
  'HTTPS',
  'ID',
  'JSON',
  'JWT',
  'LAN',
  'MCP',
  'OS',
  'PDF',
  'PR',
  'RAM',
  'SDK',
  'SQL',
  'SSH',
  'TLS',
  'TUI',
  'UI',
  'URI',
  'URL',
  'UUID',
  'UX',
  'YAML',
])

/**
 * The positions a static label sits in, and only those: the text handed to `children`, a label or hint attribute, a
 * one-element children array (an element's whole text), and the value half of a `[state, words]` pair (the status
 * words a header and a thread row share). Anything else — a `key`, an `Id`, a `DataAttribute`, a value read off the
 * model — is an id, an authored string or protocol text, and carries no label.
 */
const labelShapes: ReadonlyArray<RegExp> = [
  /\.children\(\s*'((?:[^'\\\n]|\\.)*)'/gu,
  /\.attr\(\s*'(?:aria-label|title|placeholder|alt)'\s*,\s*'((?:[^'\\\n]|\\.)*)'/gu,
  /\[\s*'((?:[^'\\\n]|\\.)*)'\s*\]/gu,
  /\[\s*'[^'\n]*'\s*,\s*'((?:[^'\\\n]|\\.)*)'\s*\]/gu,
]

const labelsOf = (text: string): ReadonlyArray<string> => {
  const labels: Array<string> = []
  for (const shape of labelShapes) for (const match of text.matchAll(shape)) if (match[1] !== undefined) labels.push(match[1])
  return labels
}

/** A label that calls the machine a Host: the person's word for it is the server, and `host.id` is the contract's. */
const callsItAHost = /\bHosts?\b/u

/**
 * A label that names the harness instead of the thing: a package specifier (`@maocode/inbox`), a command or operation
 * id (`notification-inbox/Load`), or a bare module name (`thread-panel`, `setting_styles`). A dotted contract path
 * (`host.id`) is not one: it is not a label at all.
 */
const internalScaffolding = /@[a-z0-9][\w.-]*\/|\/[A-Z]\w+|^[a-z][\w$]*(?:-[a-z][\w$]*)+$|^[a-z][\w$]*(?:_[a-z][\w$]*)+$/u

const words = (label: string): string => label.replace(/[^\p{L}]+/gu, ' ').trim()

/** A label shouted in full: every letter a capital, and not an acronym that is written that way anyway. */
const isShouted = (label: string): boolean => {
  const letters = words(label).replaceAll(' ', '')
  return letters.length >= 3 && letters === letters.toUpperCase() && letters !== letters.toLowerCase() && !acronyms.has(letters)
}

/** A rendered expression interpolating the caught error itself, instead of what `describeError` says about it. */
const rawError = /\$\{[^}]*(?:String\(|[eE]rror\b)[^}]*\}|String\(\s*\w*[eE]rror\b|\w*[eE]rror\s*\.\s*message\b/u

/** Every text a module renders, as the expression it renders: the arguments of its `children` calls. */
const renderedExpressions = (text: string): ReadonlyArray<string> => {
  const rendered: Array<string> = []
  for (const match of text.matchAll(/\.children\(/gu)) {
    const start = match.index + match[0].length
    let depth = 1
    let index = start
    for (; index < text.length; index += 1) {
      if (text[index] === '(') depth += 1
      if (text[index] === ')') depth -= 1
      if (depth === 0) break
    }
    rendered.push(text.slice(start, index))
  }
  return rendered
}

/** What one label breaks, in rule order: the recovery is to say it in the person's words. */
const rulesForLabel = (label: string): ReadonlyArray<CopyRule> => {
  const broken: Array<CopyRule> = []
  if (callsItAHost.test(label)) broken.push('host-server')
  if (internalScaffolding.test(label.trim())) broken.push('internal-scaffolding')
  if (isShouted(label)) broken.push('all-caps')
  return broken
}

/** One surface's debt, every rule counted, so a rule that stops matching is visible against its row. */
const noDebt = () => ({ 'host-server': 0, 'internal-scaffolding': 0, 'all-caps': 0, 'raw-error': 0 })

const copyDebtOfText = (text: string) => {
  const debt = noDebt()
  for (const label of labelsOf(text)) for (const rule of rulesForLabel(label)) debt[rule] += 1
  for (const rendered of renderedExpressions(text)) if (rawError.test(rendered)) debt['raw-error'] += 1
  return debt
}

/**
 * The debt of the surfaces in `files`, one row per surface whether the file exists yet or not: a surface this batch
 * creates is counted as clean from the day it lands, so its first finding fails without editing this guard.
 */
const copyDebtOf = (files: ReadonlyArray<{ readonly path: string; readonly text: string }>, surfaces: ReadonlyArray<string>) =>
  Object.fromEntries(surfaces.map(surface => [surface, copyDebtOfText(files.find(candidate => candidate.path === surface)?.text ?? '')]))

/**
 * The surfaces the guard covers first: the inbox, the thread header, and the shared status grammar they both draw
 * (indigo Needs you, red Failed, green result, muted Done, ink ring Working), listed on creation so the day its module
 * exists its labels are counted too.
 */
const copySurfaces: ReadonlyArray<string> = ['src/web/views/islands/notification-inbox.ts', 'src/web/thread-panel.ts', 'src/web/views/status-marks.ts']

/** Measured on the tree this guard landed against, per surface: only the ported surfaces are scanned. */
const copyBaseline = {
  'src/web/thread-panel.ts': noDebt(),
  'src/web/views/islands/notification-inbox.ts': noDebt(),
  'src/web/views/status-marks.ts': noDebt(),
}

describe('the copy a pane shows the person', () => {
  it('flags a Host label, an internal name and a shouted one, and leaves ids, contract paths and acronyms alone', () => {
    // The fixture pair the rule exists for: the UI's words versus the contract's identifier.
    assert.deepStrictEqual(rulesForLabel('Host not found'), ['host-server'])
    assert.deepStrictEqual(rulesForLabel('host.id'), [])
    assert.deepStrictEqual(rulesForLabel('notification-inbox/Load'), ['internal-scaffolding'])
    assert.deepStrictEqual(rulesForLabel('@maocode/inbox'), ['internal-scaffolding'])
    assert.deepStrictEqual(rulesForLabel('thread-panel'), ['internal-scaffolding'])
    assert.deepStrictEqual(rulesForLabel('NEEDS ATTENTION'), ['all-caps'])
    assert.deepStrictEqual(rulesForLabel('MCP servers'), [])
    assert.deepStrictEqual(rulesForLabel('Needs approval'), [])
    assert.deepStrictEqual(rulesForLabel('No unread notifications.'), [])
  })

  it('reads the labels a module renders, not the ids, the authored content or the protocol text it also carries', () => {
    const module = `h.li
      .key(item.id)
      .class(styles.row)
      .children(
        h.strong.children(item.title),
        h.p.attr('id', scopedId('thread-title')).children('No unread notifications.'),
        h.span.attr('aria-label', 'Needs approval').children(item.body),
      )`
    assert.deepStrictEqual(labelsOf(module), ['No unread notifications.', 'Needs approval'])
  })

  it('counts a raw caught error where a described one belongs, and not a formatted model field', () => {
    const raw = `h.p.attr('role', 'alert').children(\`Could not save: \${String(error)}\`)`
    const described = `h.p.attr('role', 'alert').children(model.error)`
    assert.deepStrictEqual(copyDebtOfText(raw), { 'host-server': 0, 'internal-scaffolding': 0, 'all-caps': 0, 'raw-error': 1 })
    assert.deepStrictEqual(copyDebtOfText(described), { 'host-server': 0, 'internal-scaffolding': 0, 'all-caps': 0, 'raw-error': 0 })
  })

  it('counts a finding added on top of a surface, so a new one can never pass as measured debt', () => {
    const surfaces = ['src/web/views/islands/notification-inbox.ts']
    const before = `h.h2.class(settingsNote).children('Notifications')`
    const after = `h.h2.class(settingsNote).children('Notifications'), h.p.children('Host not found')`
    assert.deepStrictEqual(copyDebtOf([{ path: surfaces[0] ?? '', text: before }], surfaces), {
      'src/web/views/islands/notification-inbox.ts': { 'host-server': 0, 'internal-scaffolding': 0, 'all-caps': 0, 'raw-error': 0 },
    })
    assert.deepStrictEqual(copyDebtOf([{ path: surfaces[0] ?? '', text: after }], surfaces), {
      'src/web/views/islands/notification-inbox.ts': { 'host-server': 1, 'internal-scaffolding': 0, 'all-caps': 0, 'raw-error': 0 },
    })
  })

  it.layer(NodeServices.layer)(it => {
    it.effect('the ported surfaces hold at their measured copy debt', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.resolve(import.meta.dirname, '..')
        const files: Array<{ path: string; text: string }> = []
        for (const surface of copySurfaces) {
          const full = path.join(root, surface)
          if (yield* fs.exists(full)) files.push({ path: surface, text: yield* fs.readFileString(full) })
        }
        assert.deepStrictEqual(
          copyDebtOf(files, copySurfaces),
          copyBaseline,
          'a ported surface labels in the harness’s words: say what the person is looking at (server, not Host), name no module or id, drop the shouting, and render a described error — or lower its row here when the debt goes away',
        )
      }),
    )
  })
})

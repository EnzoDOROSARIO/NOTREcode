import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { type Argument, type ArrayExpressionElement, type CallExpression, type Expression, type ObjectExpression, parseSync, Visitor } from 'oxc-parser'

/**
 * The UI's copy belongs to the person reading it (owner round 14, PP6; r14-img1). The Deliverables panel said a view
 * "names it with its `threadId` parameter" and its empty state said an agent "stores one with artifacts.put": the
 * harness talking to itself, in a parameter name and an operation id, where the person needs to know what they are
 * looking at and what they can do next.
 *
 * The guard reads the copy a plugin or the shell shows *about* a view, in the three positions it sits in:
 *
 * 1. a contribution entry's `title`, `description` and `paletteLabel` (`ui-metadata.ts`: the panel kinds, the Settings
 *    sections and the slot items the launcher, the palette and Settings list);
 * 2. an empty state's `title` and `text` (`PanelParts.empty`: what a panel says when it has nothing to draw);
 * 3. a note, a notice, a hint or a subtitle line (`.class(styles.note).children(…)` and its siblings).
 *
 * The tells are the ones a machine id leaves in prose: a backtick, an operation or setting id with a dot in it
 * (`artifacts.put`, `plugins.builtin.web-app.config.sessionMaxDays`), and a config key. Identifiers beside the copy are
 * not read: an `id`, a data attribute, a command key, and the placeholder a person types an id into (`shell.run or
 * shell_run` in the policies form) all stay what they are.
 */

/** The three tells, in the order a line reports them. */
type Tell = 'backtick' | 'id' | 'config-key'

/** A dotted identifier: an operation (`artifacts.put`), a config key (`reviews.mode`) or a nested one. */
const dottedId = /\b[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-zA-Z][a-zA-Z0-9]*(?:-[a-zA-Z0-9]+)*)+\b/gu

/** A config key anywhere in the prose, `plugins.builtin.<plugin>.config.<setting>` or a bare `plugins.<plugin>`. */
const configKey = /\bplugins\.[a-z]/u

/** What one line of copy tells about the machine behind it, with the id it names. */
const tellsOf = (line: string): ReadonlyArray<{ readonly tell: Tell; readonly example?: string }> => {
  const tells: Array<{ tell: Tell; example?: string }> = []
  if (line.includes('`')) tells.push({ tell: 'backtick' })
  const dotted = [...new Set(line.match(dottedId) ?? [])]
  if (dotted.length > 0) tells.push({ tell: 'id', example: dotted.join(', ') })
  if (configKey.test(line)) tells.push({ tell: 'config-key' })
  return tells
}

/** One copy string: where it is drawn from, the line it starts on, and its text. */
interface Copy {
  readonly where: string
  readonly line: number
  readonly text: string
}

/** A static string: a literal whatever its quotes, a template with no substitution. A computed value is not read. */
const staticText = (node: Argument | ArrayExpressionElement | Expression | undefined): string | undefined => {
  if (node === undefined || node === null || node.type === 'SpreadElement') return undefined
  if (node.type === 'Literal') return typeof node.value === 'string' ? node.value : undefined
  if (node.type !== 'TemplateLiteral' || node.expressions.length > 0) return undefined
  return node.quasis.map(quasi => quasi.value.cooked ?? quasi.value.raw).join('')
}

/** A property's name, read from an identifier or a string key (`'description'`), and nothing from a computed one. */
const propertyName = (property: ObjectExpression['properties'][number]): string | undefined => {
  if (property.type !== 'Property') return undefined
  const key = property.key
  if (key.type === 'Identifier') return key.name
  if (key.type === 'Literal') return typeof key.value === 'string' ? key.value : undefined
  return undefined
}

/** The value of a named property, or none. */
const propertyValue = (properties: ReadonlyArray<ObjectExpression['properties'][number]>, name: string): Expression | undefined => {
  const named = properties.find(property => propertyName(property) === name)
  return named?.type === 'Property' ? named.value : undefined
}

/** The contribution kinds whose `title`, `description` and `paletteLabel` are copy about a view. */
const entryTags: ReadonlyArray<string> = ['PanelKind', 'SettingsSection', 'SlotItem']

/** The class names that make a `children` line a note, a notice, a hint or a subtitle. */
const noteNames: ReadonlyArray<string> = ['note', 'notice', 'hint', 'subtitle', 'sectionNote', 'settingsNote', 'loading']

/**
 * Whether a module's text names any position the visitor reads: an entry tag, an `empty` builder, or a `children` call
 * beside a note class. Turning 18 MB of source into a JS syntax tree is what the walk spends its time on, so a module that
 * names none of them is never parsed; the names are the visitor's own, so the two cannot drift.
 */
const mayHoldCopy = (text: string) =>
  entryTags.some(tag => text.includes(tag)) || /\bempty\b/u.test(text) || (text.includes('children') && noteNames.some(name => text.includes(name)))

/** The `<tag>` of a contribution object, or none: only the kinds that carry copy about a view are read. */
const tagOf = (properties: ReadonlyArray<ObjectExpression['properties'][number]>): string | undefined => staticText(propertyValue(properties, '_tag'))

/** A class name: a string, or the token of a `styles.note` / `panelClasses.note` member or a `settingsNote` identifier. */
const classNameOf = (argument: Argument | Expression): string | undefined => {
  const literal = staticText(argument)
  if (literal !== undefined) return literal
  if (argument.type === 'Identifier') return argument.name
  if (argument.type === 'MemberExpression' && argument.property.type === 'Identifier') return argument.property.name
  return undefined
}

/** The class names a builder chain ends with, so a note line is told apart from a paragraph. */
const noteClass = new RegExp(`(?:^|\\.)(?:${noteNames.join('|')})$`, 'u')

/** The class chain a `children` call hangs off: `h.p.class(styles.note)` and every `class` before it. */
const classNamesOf = (call: CallExpression): ReadonlyArray<string> => {
  const names: Array<string> = []
  let callee = call.callee
  while (callee.type === 'MemberExpression') {
    const chainCall = callee.object
    if (chainCall.type !== 'CallExpression') break
    const builder = chainCall.callee
    if (builder.type === 'MemberExpression' && builder.property.type === 'Identifier' && builder.property.name === 'class') {
      for (const argument of chainCall.arguments) {
        const name = classNameOf(argument)
        if (name !== undefined) names.push(name)
      }
    }
    callee = chainCall.callee
  }
  return names
}

/**
 * Raw transfer hands the tree over in shared memory: the default JSON round trip was four fifths of the walk's time.
 * oxc-parser 0.148 reads `experimentalRawTransfer` (`src-js/index.js`) without declaring it in its types; `range` is its
 * default, there so the options are a `ParserOptions`.
 */
const rawTransfer = { range: false, experimentalRawTransfer: true }

/** Every copy string in one module, with the position and line it is drawn from. */
const copyOf = (path: string, text: string): ReadonlyArray<Copy> => {
  if (!mayHoldCopy(text)) return []
  const found: Array<Copy> = []
  const lineOf = (start: number) => text.slice(0, start).split('\n').length
  const metadataModule = path.endsWith('ui-metadata.ts')
  const add = (where: string, start: number, value: string | undefined) => {
    if (value === undefined || value.trim() === '') return
    found.push({ where, line: lineOf(start), text: value })
  }
  new Visitor({
    ObjectExpression(node) {
      const tag = tagOf(node.properties)
      const entry = tag !== undefined && entryTags.includes(tag) && (tag !== 'SlotItem' || metadataModule)
      if (!entry) return
      for (const key of ['title', 'description', 'paletteLabel']) {
        const value = propertyValue(node.properties, key)
        if (value !== undefined) add(`${tag}.${key}`, value.start, staticText(value))
      }
    },
    CallExpression(node) {
      const callee = node.callee
      const builder =
        callee.type === 'Identifier'
          ? callee.name
          : callee.type === 'MemberExpression' && callee.property.type === 'Identifier'
            ? callee.property.name
            : undefined
      if (builder === 'empty') {
        for (const argument of node.arguments) {
          if (argument.type !== 'ObjectExpression') continue
          for (const key of ['title', 'text']) {
            const value = propertyValue(argument.properties, key)
            if (value !== undefined) add(`empty.${key}`, value.start, staticText(value))
          }
        }
        return
      }
      if (builder !== 'children' || node.arguments.length !== 1) return
      // One rendered label, and only on a line that is a note, a notice, a hint or a subtitle.
      const argument = node.arguments[0]
      const label = staticText(argument)
      if (label === undefined || argument === undefined) return
      if (!classNamesOf(node).some(name => noteClass.test(name))) return
      add('note', argument.start, label)
    },
  }).visit(parseSync(path, text, rawTransfer).program)
  return found
}

/** A generated module is not written by a person, so it carries no copy to fix. */
const generated = '.gen.ts'

/** The shell's own copy modules: a view the batch moved into a plugin is covered by the plugin walk. */
const shellRoots: ReadonlyArray<string> = ['apps/web/src/web/views', 'apps/web/src/web/shell']

describe('the words a view shows the person', () => {
  it('flags a backtick, a dotted id and a config key, and reads prose, an acronym and a checkable count as clean', () => {
    const tells = (line: string) => tellsOf(line).map(tell => tell.tell)
    // The two strings r14-img1 showed.
    assert.deepStrictEqual(tells('A view that opens this panel from a thread names it with its `threadId` parameter.'), ['backtick'])
    assert.deepStrictEqual(tells('An agent stores one with artifacts.put, and a file attached to a message lands here too.'), ['id'])
    assert.deepStrictEqual(tells('Past the longest session this server allows (plugins.builtin.web-app.config.sessionMaxDays).'), ['id', 'config-key'])
    // The rewrites that replaced them, and copy that never named the machine.
    assert.deepStrictEqual(tells('These are the newest files of the whole installation. Open this panel beside a thread to see only that thread’s files.'), [])
    assert.deepStrictEqual(tells('No file on this thread yet.'), [])
    assert.deepStrictEqual(tells('Ask the agent for a page or a diagram, or attach a file to a message, and it lands here too.'), [])
    assert.deepStrictEqual(tells('Run a task in several workspaces and keep the best: 2 of 3 kept.'), [])
  })

  it('reads a description, an empty state and a note line, and skips an id beside the copy', () => {
    const module = `
      const panel = { _tag: 'PanelKind', id: 'deliverables', title: 'Deliverables', description: 'Files agents stored.' }
      const empty = PanelParts.empty(h, { title: 'No file stored yet', text: 'An agent stores one with artifacts.put.' })
      const note = h.p.class(panelClasses.note).children('A view names it with its \`threadId\` parameter.')
      const field = h.input.attr('placeholder', 'shell.run or shell_run').attr('data-command', 'thread-panel')
    `
    assert.deepStrictEqual(
      copyOf('plugins/x/src/ui/deliverables.ts', module).map(entry => [entry.where, entry.line, entry.text]),
      [
        ['PanelKind.title', 2, 'Deliverables'],
        ['PanelKind.description', 2, 'Files agents stored.'],
        ['empty.title', 3, 'No file stored yet'],
        ['empty.text', 3, 'An agent stores one with artifacts.put.'],
        ['note', 4, 'A view names it with its `threadId` parameter.'],
      ],
    )
  })

  it('parses only a module whose text names a copy position, so the walk over every plugin stays a quick static read', () => {
    assert.isTrue(mayHoldCopy("const panel = { _tag: 'PanelKind', title: 'Deliverables' }"))
    assert.isTrue(mayHoldCopy("PanelParts.empty(h, { title: 'Nothing yet' })"))
    assert.isTrue(mayHoldCopy("h.p.class(styles.note).children('A note.')"))
    assert.isTrue(mayHoldCopy("h.p.class(settingsNote).children('A note.')"))
    assert.isFalse(mayHoldCopy("export const store = Effect.gen(function* () { return yield* Kernel.invoke('artifacts.put') })"))
    assert.isFalse(mayHoldCopy("h.p.class(styles.row).children('A row.')"))
  })

  it.layer(NodeServices.layer)(it => {
    it.effect('names no id, config key or backtick in the copy about a view', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = path.resolve(import.meta.dirname, '..')
        // Walked from the repository root, so a plugin added tomorrow is counted with no edit here.
        const repository = path.resolve(root, '..', '..')
        const plugins = (yield* fs.readDirectory(path.join(repository, 'plugins'))).filter(name => !name.startsWith('.'))
        // Read side by side: a loaded test host spends its time waiting on each of the ~1,750 reads, not on the reading.
        const listed = yield* Effect.forEach(
          [...plugins.map(plugin => `plugins/${plugin}/src`), ...shellRoots],
          directory =>
            fs.readDirectory(path.join(repository, directory), { recursive: true }).pipe(
              Effect.map(entries => [...entries].sort().flatMap(name => (name.endsWith('.ts') && !name.endsWith(generated) ? [`${directory}/${name}`] : []))),
              Effect.catch(() => Effect.succeed<ReadonlyArray<string>>([])),
            ),
          { concurrency: 16 },
        )
        const sources = yield* Effect.forEach(
          listed.flat(),
          module => Effect.map(fs.readFileString(path.join(repository, module)), text => ({ module, text })),
          { concurrency: 16 },
        )
        const findings: Array<string> = []
        for (const { module, text } of sources) {
          for (const copy of copyOf(module, text)) {
            const tells = tellsOf(copy.text)
            if (tells.length === 0) continue
            const named = tells.map(tell => (tell.example === undefined ? tell.tell : `${tell.tell} ${tell.example}`)).join(', ')
            findings.push(`${module}:${copy.line} (${copy.where}) says ${named}: ${copy.text}`)
          }
        }
        assert.deepStrictEqual(
          findings.sort(),
          [],
          'the copy about a view names the machine: say what the person sees or can do, in their words, and keep the id, the config key and the backtick out of it',
        )
      }),
    )
  })
})

import { Array, Effect, type FileSystem, Path, Schema } from 'effect'
import { CompositionGuards } from '../composition/guards.ts'
import { Tree } from '../composition/tree.ts'
import { AllowedHints, HandEdits } from '../obvious/hints.ts'
import { AllowedCrossing, PluginImports } from '../plugin-boundaries/imports.ts'
import { PluginWorkspace } from '../plugin-boundaries/workspace.ts'
import type { TreeRule } from './rule.ts'
import { errorHints, handEdits } from './rules/hints.ts'
import { imports } from './rules/imports.ts'
import { islandParams, sharedReaders } from './rules/island-params.ts'
import { cssBindings, labels, nativeTitles } from './rules/web.ts'
import { type TreeReading, TreeRules } from './tree.ts'

/** One offence: the rule, the file to open and what is wrong there. */
interface Red {
  readonly rule: string
  readonly file: string
  readonly message: string
}

type Finding = Omit<Red, 'rule'>

interface Judged {
  readonly root: string
  readonly tree: TreeReading
}

/**
 * One judgement over the reading: green is an empty list. The test file asserts each verdict and the command
 * (`main.ts`) prints them, so the two cannot disagree on what a rule refuses.
 */
interface TreeVerdict {
  readonly id: string
  readonly title: string
  readonly judge: (options: Judged) => Effect.Effect<ReadonlyArray<Finding>, unknown, FileSystem.FileSystem | Path.Path>
}

const readText = Effect.fn('tree verdict read')(function* (root: string, file: string) {
  const [read] = yield* Tree.read({ root, paths: [file] })

  return read?.text ?? ''
})

/** Text a person authored in a fixture, not a label the product draws: the file and the exact text. */
const authored: ReadonlyArray<readonly [string, string]> = [['plugins/workstream/ui/scenes.ts', 'Diffs: a folder tree or a flat list']]

const bannedWords = (principles: string): ReadonlyArray<string> => {
  const section = principles.split('### One word per concept')[1]?.split('\n## ')[0] ?? ''
  const rows = section.split('\n').filter(line => line.startsWith('|') && !line.startsWith('| --'))

  return rows.slice(1).flatMap(row => [...(row.split('|')[3] ?? '').matchAll(/`([^`]+)`/gu)].map(match => match[1] ?? ''))
}

/** A rule whose fact is already the offending lines (`file:line …`). */
const lineVerdict = (rule: TreeRule<ReadonlyArray<string>>, title: string, advice = ''): TreeVerdict => ({
  id: rule.id,
  title,
  judge: ({ tree }) =>
    Effect.succeed([...tree.factsOf(rule)].flatMap(([file, lines]) => lines.map(line => ({ file, message: advice === '' ? line : `${line}: ${advice}` })))),
})

/** The fewest files a rule must have read: a scan that reached nothing would pass whatever the tree holds. */
const floors: ReadonlyArray<readonly [Pick<TreeRule, 'id' | 'reads'>, number]> = [
  [imports, 3000],
  [labels, 1000],
  [islandParams, 1000],
  [cssBindings, 300],
  [nativeTitles, 300],
  [handEdits, 1000],
]

const reach: TreeVerdict = {
  id: 'reach',
  title: 'every rule reached the files it judges',
  judge: ({ tree }) =>
    Effect.sync(() => [
      ...tree.unreadable.map(file => ({ file, message: `${file} could not be read, so no rule judged it: restore its permissions` })),
      ...TreeRules.all.flatMap(rule => {
        const least = floors.find(([floored]) => floored.id === rule.id)?.[1] ?? 0
        const count = tree.readBy(rule).length
        return count > least ? [] : [{ file: 'tooling/tree-rules/tree.ts', message: `${rule.id} read ${count} file(s), expected more than ${least}` }]
      }),
    ]),
}

const vocabulary: TreeVerdict = {
  id: 'vocabulary',
  title: 'no label or description says a word PRINCIPLES.md bans',
  judge: Effect.fn('vocabulary judge')(function* ({ root, tree }) {
    const banned = bannedWords(yield* readText(root, 'PRINCIPLES.md'))
    const lost = ['conversation', 'diffs', 'change set'].filter(word => !banned.includes(word))
    if (!Array.isReadonlyArrayEmpty(lost)) return [{ file: 'PRINCIPLES.md', message: `the glossary table no longer parses: it lost ${lost.join(', ')}` }]
    const pattern = new RegExp(`\\b(${banned.map(word => word.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|')})\\b`, 'iu')

    return [...tree.factsOf(labels)].flatMap(([file, found]) =>
      found.flatMap(label => {
        if (authored.some(([where, text]) => where === file && text === label)) return []
        const word = pattern.exec(label.replaceAll(/`[^`]*`/gu, ''))?.[1]
        return word === undefined
          ? []
          : [{ file, message: `"${word}" in ${JSON.stringify(label.slice(0, 120))}: say the canonical word from PRINCIPLES.md § One word per concept` }]
      }),
    )
  }),
}

const islandProvides: TreeVerdict = {
  id: islandParams.id,
  title: 'every provide of a params-reading layer in the repository builds per instance',
  judge: ({ tree }) =>
    Effect.sync(() =>
      sharedReaders(tree.factsOf(islandParams)).map(at => ({
        file: at.split(':')[0] ?? at,
        message: `${at}: pass { local: true } to this Component.provide call: its layers read the panel params`,
      })),
    ),
}

const allowedHintsFile = 'tooling/obvious/allow.json'

const hints: TreeVerdict = {
  id: handEdits.id,
  title: 'no hint sends a person to edit config.json or to paste a JSON object',
  judge: Effect.fn('hand edits judge')(function* ({ root, tree }) {
    const allow = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(AllowedHints))(yield* readText(root, allowedHintsFile))
    const report = HandEdits.judge([...tree.factsOf(handEdits).values()].flat(), allow)

    return [
      ...report.violations.map(violation => ({ file: violation.path, message: `${violation.path}:${violation.line} [${violation.rule}] ${violation.text}` })),
      ...report.stale.map(entry => ({ file: allowedHintsFile, message: `stale entry, delete it: ${entry.path} ${entry.match}` })),
    ]
  }),
}

/** A test drives another plugin's real implementation on purpose: only the plugin's own code is judged. */
const crosses = (file: string) => /^plugins\/[^/]+\//u.test(file) && !file.split('/').includes('test')

const boundaries: TreeVerdict = {
  id: 'plugin-boundaries',
  title: 'the workspace has no new import of another plugin’s internals',
  judge: Effect.fn('plugin boundaries judge')(function* ({ root, tree }) {
    const AllowFile = Schema.fromJsonString(Schema.Array(AllowedCrossing))
    const allow = yield* Schema.decodeUnknownEffect(AllowFile)(yield* readText(root, 'tooling/plugin-boundaries/allow.json'))
    const packages = yield* PluginWorkspace.packages(root)
    const read = tree.readBy(imports).filter(crosses).length
    // A scan that read nothing would pass whichever way the plugins import each other: say what it covered.
    if (packages.length <= 40 || read <= 500)
      return [{ file: 'tooling/plugin-boundaries/workspace.ts', message: `the scan covered ${packages.length} plugin packages and ${read} sources` }]
    const files = [...tree.factsOf(imports)].filter(([file]) => crosses(file)).map(([path, found]) => ({ path, imports: found }))

    return PluginImports.cross({ files, plugins: packages })
      .filter(crossing => !PluginImports.allowed(crossing, allow))
      .map(crossing => ({
        file: crossing.from,
        message: `${PluginImports.describe(crossing)}: import another plugin through the specifiers its package exports`,
      }))
  }),
}

/** The file a frozen key names: a module, or a package's manifest; the guard's frozen list when it names neither. */
const fileOf = (options: { readonly key: string; readonly fallback: string }): string => {
  const named = /^[\w.@-]+(?:\/[\w.@-]+)+/u.exec(options.key)?.[0]
  if (named === undefined) return options.fallback
  return /^(?:apps|packages|plugins)\/[^/]+$/u.test(named) ? `${named}/package.json` : named
}

const frozen = (guard: (typeof CompositionGuards.all)[number]): TreeVerdict => ({
  id: guard.id,
  title: `${guard.row}: ${guard.rule}`,
  judge: ({ root, tree }) =>
    Effect.map(CompositionGuards.judge({ root, tree: Effect.succeed(tree), guard }), verdict => {
      const list = `tooling/composition/test/${guard.id}.allow.json`
      return [
        ...verdict.grown.map(line => ({ file: fileOf({ key: line, fallback: list }), message: `${line}: ${guard.rule}` })),
        ...verdict.stale.map(line => ({ file: list, message: `${line} offends less now: shrink the list with \`${CompositionGuards.regenerate(guard)}\`` })),
      ]
    }),
})

const verdicts: ReadonlyArray<TreeVerdict> = [
  reach,
  vocabulary,
  lineVerdict(nativeTitles, 'uses data-tip, never a native title, inside the shell'),
  lineVerdict(
    cssBindings,
    'keeps style objects private to the view so the extractor emits their rules',
    'inline the style or keep it in a non-exported constant beside css.class or css',
  ),
  islandProvides,
  hints,
  lineVerdict(errorHints, 'every tagged error carries a hint, or says why it cannot'),
  boundaries,
  ...CompositionGuards.all.map(frozen),
]

/** One verdict's reds. A judgement that cannot run (a missing or unreadable list) is a red of its own, never a pass. */
const redsOf = (verdict: TreeVerdict, options: Judged) =>
  verdict.judge(options).pipe(
    Effect.map(found => found.map((finding): Red => ({ rule: verdict.id, ...finding }))),
    Effect.catch(error =>
      Effect.succeed<ReadonlyArray<Red>>([{ rule: verdict.id, file: 'tooling/tree-rules/verdicts.ts', message: `could not judge: ${String(error)}` }]),
    ),
  )

/** Every judgement over one reading of the tree. */
export class TreeVerdicts {
  static readonly all = verdicts
  static readonly redsOf = redsOf
}

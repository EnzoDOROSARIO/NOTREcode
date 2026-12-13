import { PluginControl } from '@notrecode/runtime-contracts/services'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Path, Schema } from 'effect'
import type { BuiltinPlugin } from './builtins.ts'
import { builtin } from './builtin.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

const SkillsConfig = Schema.Struct({
  /** Project folders holding `<name>/SKILL.md`, relative to the project; earlier ones win. Default `.agents/skills`, `.claude/skills`. */
  projectRoots: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)).annotate({
    description: 'Project folders holding `<name>/SKILL.md`, relative to the project; earlier ones win. Default `.agents/skills`, `.claude/skills`.',
  }),
})

const PromptStashConfig = Schema.Struct({
  /** Rows the library keeps; a write past it returns `limit` and changes nothing. Default 50. */
  maxPrompts: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000 }))).annotate({
    description: 'Rows the library keeps; a write past it returns `limit` and changes nothing. Default 50.',
  }),
  /** Total title + body characters the library keeps; a write past it returns `limit` and changes nothing. Default 450 000. */
  maxLibraryCharacters: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 10_000_000 }))).annotate({
    description: 'Total title + body characters the library keeps; a write past it returns `limit` and changes nothing. Default 450 000.',
  }),
})

/** Mirrors `WhiteboardOptions` in `@notrecode/whiteboard`, so reading the built-in list never loads the plugin. */
const WhiteboardConfig = Schema.Struct({
  maxSceneBytes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 64 * 1024, maximum: 64 * 1024 * 1024 }))).annotate({
    description: 'Largest serialized scene (elements, images, background) one board stores, in bytes. Default 921 600 (900 KiB).',
  }),
})

/**
 * Content packs install besides plugins: skills (`skills.*`, on by default; nothing is read until a call) and the
 * prompt library (`prompts.*`, off by default: its setup migrates a SQLite table, so a pack with prompts enables it).
 */
const contentBuiltins = (): ReadonlyArray<BuiltinPlugin> => [
  builtin({
    id: 'skills',
    description: 'Skills: SKILL.md folders installed under <home>/skills (packs) or in the project (.agents/skills), listed and read on demand.',
    enabledByDefault: true,
    config: SkillsConfig,
    manifest: { tags: ['agents'], area: 'models', name: 'Skills', capabilities: { operations: ['skills.*'], permissions: ['fs'] } },
    load: async config => {
      const { skillsPlugin } = await loadPlugin('@notrecode/skills')
      return [
        definePlugin({
          id: 'skills',
          version: '0.1.0',
          operations: (await import('@notrecode/skills/contracts')).operations,
          setup: Effect.gen(function* () {
            const control = yield* PluginControl
            const path = yield* Path.Path
            const active = yield* control.active
            const project = control.project
            return yield* skillsPlugin({
              installed: path.join(control.home, 'skills'),
              project: project === null ? [] : (config.projectRoots ?? ['.agents/skills', '.claude/skills']).map(root => path.resolve(project, root)),
              // `tools.exposed` belongs to the mcp built-in; marking without it would target an operation this generation lacks.
              expose: active.builtin.includes('mcp'),
            }).setup
          }),
        }),
      ]
    },
  }),
  // On by default: it reads nothing and runs nothing, it only adds the panel a tab strip's `+` opens.
  builtin({
    id: 'launcher',
    description: "The new tab's launcher: a strip's + opens a list of the views this page can open, with a search; off, + opens a new thread.",
    enabledByDefault: true,
    config: Schema.Struct({}),
    manifest: { tags: ['ui'], area: 'general', name: 'New tab launcher', capabilities: { operations: [] } },
    load: async () => [(await loadPlugin('@notrecode/launcher')).launcherPlugin()],
  }),
  builtin({
    id: 'prompt-stash',
    description: 'The prompt library: reusable prompt snippets (prompts.list, prompts.save, prompts.remove) over SQLite.',
    enabledByDefault: false,
    config: PromptStashConfig,
    manifest: { tags: ['agents'], area: 'general', name: 'Prompt library', capabilities: { operations: ['prompts.*'] } },
    load: async config => [(await loadPlugin('@notrecode/prompt-stash')).promptStashPlugin(config)],
  }),
  // Off by default: its eight verbs join every agent's tool list once it is on.
  builtin({
    id: 'whiteboard',
    description: 'Excalidraw whiteboards per thread and project: agents draw shapes, text and arrows, read boards back and export PNG/SVG (whiteboard.*).',
    enabledByDefault: false,
    config: WhiteboardConfig,
    manifest: { tags: ['ui', 'collaboration'], area: 'general', name: 'Whiteboard', capabilities: { operations: ['whiteboard.*'] } },
    load: async config => [(await loadPlugin('@notrecode/whiteboard')).whiteboardPlugin(config)],
  }),
  // Off by default: a design tool for whoever builds views. Once on, the UI kit panel opens from the palette and its
  // one query (`kit.catalog`) joins the tool list.
  builtin({
    id: 'ui-kit',
    description: 'The UI kit panel: every shared component in its variants and states, and every design token, searchable (kit.catalog).',
    enabledByDefault: false,
    config: Schema.Struct({}),
    manifest: { tags: ['ui'], area: 'general', name: 'UI kit', capabilities: { operations: ['kit.*'] } },
    load: async () => [(await loadPlugin('@notrecode/ui-kit')).uiKitPlugin()],
  }),
]

export const ContentRuntime = { builtins: contentBuiltins }

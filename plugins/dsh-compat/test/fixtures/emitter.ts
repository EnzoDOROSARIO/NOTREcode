/**
 * A DSH/Cordis plugin fixture in the shape dsh-compat applies: `manifest` is the `package.json` the package ships,
 * `inject` names the Cordis services it needs, `apply` registers one tool, and that tool emits one non-internal event
 * while it runs. dsh-compat forwards that event to `events.publish` (source `dsh/<package>`) when the import was
 * granted `operation:events.publish`, which is what `test/events.system.test.ts` watches.
 *
 * `test/events.system.test.ts` writes `manifest` as the package's `package.json` and this file as its `index.ts`, then
 * imports the copy exactly like an installed DSH plugin. TypeScript because the repository's typecheck reads every
 * fixture; the annotations sit on the boundary only (the Cordis surface the runner provides), and Node 24 strips them
 * when the child imports the copy. Nothing else about the plugin is TS: no build step, no dependency of its own.
 */

/** A JSON value, the shape a DSH tool's parameter and output schemas have. */
type Json = null | boolean | number | string | ReadonlyArray<Json> | { readonly [key: string]: Json }

/** The one tool the fixture registers, in the subset of the DSH tool contract dsh-compat reads. */
interface EmitterTool {
  readonly name: string
  readonly description: string
  readonly parameters: Json
  readonly output: { readonly schema: Json }
  readonly execute: (args: { readonly note?: string | undefined }) => Promise<{ readonly emitted: string }>
}

/** The Cordis services the runner provides and this plugin leans on. */
interface EmitterContext {
  readonly tools: { readonly register: (tool: EmitterTool) => void }
  readonly emit: (name: string, payload: Json) => void
}

/** The `package.json` of the package the test writes this module into. */
export const manifest = {
  name: '@fixture/emitter',
  version: '0.0.1',
  private: true,
  description: 'A Cordis plugin fixture whose one tool emits a non-internal event during the call.',
  license: 'MIT',
  type: 'module',
  main: './index.ts',
  exports: { '.': './index.ts' },
} as const

export const name = 'fixture-emitter'

export const inject = ['tools']

export const apply = (ctx: EmitterContext): void => {
  ctx.tools.register({
    name: 'emit_note',
    description: 'Records a note as a DSH event; proves a plugin event emitted during a call reaches events.watch.',
    parameters: {
      type: 'object',
      properties: { note: { type: 'string' } },
      required: ['note'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', properties: { emitted: { type: 'string' } }, required: ['emitted'] },
    },
    execute: async args => {
      const note = args.note ?? ''
      ctx.emit('fixture/note', { note })
      return { emitted: note }
    },
  })
}

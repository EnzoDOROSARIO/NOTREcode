import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { InstructionDocument, instructionsResolve } from '@maocode/instructions/contracts'
import { Effect, Schema } from 'effect'
import { classes, inlineError, phoneTargets, settingsNote, settingsPanel } from '../../design/common.ts'
import { css } from '../../design/css.ts'
import { IslandEvents } from '../../effect-ui/island.ts'
import { describeError } from '../../errors.ts'
import { KernelClient } from '../../kernel-client.ts'
import { buttonClasses } from '../../ui/button-classes.ts'

/**
 * The Instructions section (`plans/ui-parity.md` §4.11): the AGENTS.md, CLAUDE.md and rule files that apply to this
 * project, in the order they load, each with its scope, why it applied and its size (`instructions.resolve`). The
 * operation wants the directory to resolve, which only `runtime.info` reports, so the island reads that one field and
 * decodes it here. An Effect UI island (`effect-ui/island.ts`) opened as a Settings tab.
 */

/** The one field of `runtime.info` this section reads: the project the installation runs for, when there is one. */
const RuntimeInfoProject = Schema.Struct({ project: Schema.NullOr(Schema.String) })

export const InstructionsMessage = UiSchema.TaggedEnum({
  Loaded: { project: Schema.NullOr(Schema.String), workspaceRoot: Schema.String, documents: Schema.Array(InstructionDocument) },
  ClickedReload: {},
  Failed: { message: Schema.String },
})

/** `runtime.info` for the project, then `instructions.resolve` in it: the files that apply, outermost first. */
export class LoadInfo extends Command.Service<LoadInfo>()('instructions-island/LoadInfo', {
  args: {},
  success: InstructionsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        Effect.gen(function* () {
          const raw = yield* client.invokeById('runtime.info', {})
          const { project } = yield* Schema.decodeUnknownEffect(RuntimeInfoProject)(raw)
          if (project === null) return InstructionsMessage.Loaded({ project: null, workspaceRoot: '', documents: [] })
          const resolved = yield* client.invoke(instructionsResolve, { cwd: project })
          return InstructionsMessage.Loaded({ project, workspaceRoot: resolved.workspaceRoot, documents: resolved.documents })
        }).pipe(Effect.match({ onSuccess: loaded => loaded, onFailure: error => InstructionsMessage.Failed({ message: describeError(error) }) }))
    }),
  )
}

const pillBase = { paddingBlock: 0, $raw: { paddingInline: '7px' }, borderRadius: 'full', fontSize: '2xs', fontWeight: 'medium' } as const

const pills = {
  global: css.class(pillBase, { backgroundColor: 'bg-muted', color: 'fg-muted' }),
  project: css.class(pillBase, { backgroundColor: 'accent-subtle', color: 'accent-ink' }),
  directory: css.class(pillBase, { backgroundColor: 'success-subtle', color: 'success-ink' }),
}

const styles = {
  header: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1.5 }),
  facts: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }),
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  head: css.class({ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }),
  order: css.class({ flex: 'none', width: '20px', color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  path: css.class({ fontFamily: 'mono', fontSize: 'xs', overflowWrap: 'anywhere' }),
  reason: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
}

const InstructionsModel = Schema.Struct({
  project: Schema.NullOr(Schema.String),
  workspaceRoot: Schema.String,
  documents: Schema.Array(InstructionDocument),
  error: Schema.String,
  busy: Schema.Boolean,
})

type InstructionsModel = typeof InstructionsModel.Type
type DocumentRow = typeof InstructionDocument.Type

const InstructionsDef = Html.component({ name: 'Instructions', model: InstructionsModel, message: InstructionsMessage, events: IslandEvents })

/** A size a person reads: a rule file is small, so bytes matter more than a rounded kilobyte. */
const sizeText = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} kB`)

/** Why the document was considered, in the words a reader can act on. */
const reasonText = (document: DocumentRow): string => {
  const reason = document.reason
  switch (reason._tag) {
    case 'GlobalRoot':
      return `from the global root ${reason.root}`
    case 'Ancestor':
      return `in the workspace at ${reason.directory}`
    case 'Nested':
      return `in ${reason.directory}, for ${reason.touched}`
    case 'Imported':
      return `imported by ${reason.by} (depth ${reason.depth})`
  }
}

/** The `applyTo` rule that selected a document, when it had one; otherwise the patterns it carries. */
const matchText = (document: DocumentRow): string | null => {
  if (document.applyTo === undefined) return null
  if (document.matched === undefined) return `applies to ${document.applyTo.join(', ')}`
  return `applies to ${document.matched.pattern} (${document.matched.path})`
}

const documentRowView = InstructionsDef.fragment((h, document: DocumentRow, index: number) => {
  const match = matchText(document)
  return h.li
    .attr('data-instruction', String(index + 1))
    .attr('data-instruction-path', document.path)
    .class(styles.row)
    .children(
      h.div
        .class(styles.head)
        .children(
          h.span.class(styles.order).children(`${index + 1}.`),
          h.span.class(styles.path).children(document.path),
          h.span.class(pills[document.scope]).attr('data-instruction-scope', document.scope).children(document.scope),
          h.span.class(styles.facts).children(sizeText(new TextEncoder().encode(document.content).length)),
        ),
      h.p.class(styles.reason).children(reasonText(document)),
      match === null ? [] : h.p.class(styles.reason).children(match),
    )
})

export const InstructionsNoDeps = InstructionsDef.make({
  init: $ => $.set({ project: null, workspaceRoot: '', documents: [], error: '', busy: false }).run(LoadInfo.make()),
  update: {
    Loaded: ($, { project, workspaceRoot, documents }) => $.evolve({ project, workspaceRoot, documents, busy: false, error: '' }),
    ClickedReload: $ => $.evolve({ busy: true, error: '' }).run(LoadInfo.make()),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) => {
    const none = model.project !== null && model.documents.length === 0 && model.error === ''
    return h.section
      .attr('id', 'instructions-panel')
      .attr('aria-busy', String(model.busy))
      .class(classes(settingsPanel, phoneTargets))
      .children(
        model.error === ''
          ? h.p.attr('id', 'instructions-error')
          : h.p.attrs({ id: 'instructions-error', role: 'alert' }).class(inlineError).children(model.error),
        model.project === null
          ? h.p.attr('data-instructions-empty', '').class(settingsNote).children('No project open: instruction files belong to a directory.')
          : [],
        model.project === null
          ? []
          : h.div
              .attr('data-instructions-header', '')
              .class(styles.header)
              .children(
                h.p
                  .attr('data-workspace-root', model.workspaceRoot)
                  .class(styles.facts)
                  .children(`${model.workspaceRoot} · ${model.documents.length} file(s) apply here.`),
                h.div.class(styles.actions).children(
                  Button(h, { props: { type: 'button', disabled: model.busy }, onPress: InstructionsMessage.ClickedReload() })
                    .attr('data-action', 'reload')
                    .class(buttonClasses.secondarySm)
                    .children('Check again'),
                ),
              ),
        none ? h.p.attr('data-instructions-empty', '').class(settingsNote).children('No instruction file applies here.') : [],
        model.project === null || model.documents.length === 0
          ? []
          : h.ul
              .attr('data-instruction-list', '')
              .class(styles.list)
              .children(...model.documents.map((document, index) => documentRowView(h, document, index))),
      )
  },
})

/** What the section tells the shell: nothing, an island's one event is its panels' (`effect-ui/island.ts`). */
export const InstructionsEvents = IslandEvents

/** Instructions on Effect UI: its Command reads both operations through the page's connection. */
export const Instructions = InstructionsNoDeps.pipe(Component.provide([LoadInfo.layer]))

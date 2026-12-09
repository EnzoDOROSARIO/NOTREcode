import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { describeError } from '@maocode/web-plugin/errors'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { panelClasses, PanelParts } from '@maocode/web-plugin/panel'
import { Effect, Layer, Schema } from 'effect'
import { type DiskThread, diskPreview, diskReclaim, diskScan, diskUsage } from '../contracts.ts'

/**
 * The Storage panel: the volume and its floor, each thread's workspace ranked by what reclaiming it would free, the
 * shared caches, and the preview receipt a person confirms before anything is removed. Docker's disk usage gives the
 * four numbers (size / shared / unique / reclaimable) and the in-use refusals; DaisyDisk and Nix give the receipt shape
 * (gather, review, commit). Nothing is preselected; a blocked row names the action that would unblock it.
 * `docs/research/disk-usage-2026-12-07.md`.
 */

/** Bytes as one short line in the reader's units, tabular in the table because every number is compared down a column. */
const bytes = (value: number): string => {
  if (value >= 1024 ** 4) return `${(value / 1024 ** 4).toFixed(1)} TB`
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(1)} GB`
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`
  if (value >= 1024) return `${(value / 1024).toFixed(0)} KB`
  return `${String(value)} B`
}

const minutesAgo = (at: number | null): string => {
  if (at === null) return 'never'
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${String(minutes)} min ago`
  return `${String(Math.round(minutes / 60))} h ago`
}

const DiskMessage = UiSchema.TaggedEnum({
  Loaded: { usage: diskUsage.output },
  Failed: { message: Schema.String },
  ClickedScan: {},
  Scanned: { state: Schema.String },
  ClickedPreview: { kind: Schema.Literals(['thread-workspace', 'store-prune']), id: Schema.String },
  Previewed: { receipt: diskPreview.output },
  ClickedReclaim: {},
  Cancelled: {},
  Confirmed: {},
  Reclaimed: { result: diskReclaim.output },
})

export class LoadUsage extends Command.Service<LoadUsage>()('disk-island/LoadUsage', {
  args: {},
  success: DiskMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(diskUsage, {}).pipe(
          Effect.match({
            onSuccess: usage => DiskMessage.Loaded({ usage }),
            onFailure: error => DiskMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** One walk in the background; the panel keeps drawing the previous numbers until the next read lands. */
export class Scan extends Command.Service<Scan>()('disk-island/Scan', {
  args: {},
  success: DiskMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(diskScan, {}).pipe(
          Effect.match({
            onSuccess: answer => DiskMessage.Scanned({ state: answer.state }),
            onFailure: error => DiskMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The receipt for one item: bytes that die, bytes that stay shared, rebuild cost, what is skipped. */
export class Preview extends Command.Service<Preview>()('disk-island/Preview', {
  args: { kind: Schema.Literals(['thread-workspace', 'store-prune']), id: Schema.String },
  success: DiskMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ kind, id }: { readonly kind: 'thread-workspace' | 'store-prune'; readonly id: string }) =>
        client.invoke(diskPreview, { kind, ids: [id] }).pipe(
          Effect.match({
            onSuccess: receipt => DiskMessage.Previewed({ receipt }),
            onFailure: error => DiskMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The confirmation is a person's: the page dialog asks, and only its answer runs the removal. */
export class AskReclaim extends Command.Service<AskReclaim>()('disk-island/AskReclaim', {
  args: { title: Schema.String, body: Schema.String, confirmLabel: Schema.String },
  success: DiskMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ title, body, confirmLabel }: { readonly title: string; readonly body: string; readonly confirmLabel: string }) =>
        askPerson<typeof DiskMessage.Type>(dialogs, {
          plugin: 'disk',
          title,
          body,
          confirmLabel,
          tone: 'danger',
          yes: DiskMessage.Confirmed(),
          no: DiskMessage.Cancelled(),
          busy: message => DiskMessage.Failed({ message }),
        })
    }),
  )
}

export class Reclaim extends Command.Service<Reclaim>()('disk-island/Reclaim', {
  args: { kind: Schema.Literals(['thread-workspace', 'store-prune']), ids: Schema.Array(Schema.String), expectedFreeBytes: Schema.Number },
  success: DiskMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ kind, ids, expectedFreeBytes }: { readonly kind: 'thread-workspace' | 'store-prune'; readonly ids: ReadonlyArray<string>; readonly expectedFreeBytes: number }) =>
        client.invoke(diskReclaim, { kind, ids: [...ids], expectedFreeBytes, confirm: true }).pipe(
          Effect.match({
            onSuccess: result => DiskMessage.Reclaimed({ result }),
            onFailure: error => DiskMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  volume: css.class({ display: 'flex', flexDirection: 'column', gap: 1, paddingBlock: 1.25 }),
  bar: css.class({ position: 'relative', height: '10px', borderRadius: 'xs', backgroundColor: 'bg-muted', overflow: 'hidden' }),
  used: css.class({ height: '100%', backgroundColor: 'accent' }),
  tick: css.class({ position: 'absolute', top: 0, bottom: 0, width: '2px', backgroundColor: 'danger' }),
  facts: css.class({ display: 'flex', gap: 2, flexWrap: 'wrap', color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  title: css.class({ fontWeight: 'medium', fontSize: 'md', overflowWrap: 'anywhere' }),
  split: css.class({ display: 'flex', height: '6px', borderRadius: 'xs', overflow: 'hidden', backgroundColor: 'bg-muted' }),
  unique: css.class({ backgroundColor: 'accent' }),
  shared: css.class({ backgroundColor: 'border-strong' }),
  roles: css.class({ color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' }),
  chip: css.class({ fontSize: 'xs', color: 'fg-muted', borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'sm', paddingInline: 0.75 }),
  receipt: css.class({ display: 'flex', flexDirection: 'column', gap: 1, padding: 1.75, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'md' }),
  receiptHead: css.class({ display: 'flex', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap', fontWeight: 'medium' }),
  never: css.class({ fontSize: 'sm', color: 'fg-muted' }),
}

const DiskModel = Schema.Struct({
  usage: Schema.NullOr(diskUsage.output),
  receipt: Schema.NullOr(diskPreview.output),
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type DiskModel = typeof DiskModel.Type

const DiskDef = Html.component({ name: 'Storage', model: DiskModel, message: DiskMessage, events: IslandEvents })

const threadRow = DiskDef.fragment((h, model: DiskModel, thread: DiskThread) => {
  const reclaimable = Math.max(0, thread.uniqueBytes)
  const total = Math.max(1, thread.sizeBytes)
  const uniqueShare = Math.round((thread.uniqueBytes / total) * 100)
  return h.li
    .key(thread.thread)
    .class(styles.row)
    .attr('data-disk-thread', thread.thread)
    .children(
      h.div
        .class(styles.head)
        .children(
          h.span.class(styles.title).children(thread.title),
          h.span.class(styles.facts).children(
            h.span.class(styles.chip).children(thread.state),
            h.span.attr('data-disk-reclaimable', '').children(`${bytes(reclaimable)} reclaimable`),
            h.span.children(bytes(thread.sizeBytes)),
          ),
        ),
      h.div
        .attr('role', 'img')
        .attr('aria-label', `${bytes(thread.uniqueBytes)} frees, ${bytes(thread.sharedBytes)} stays shared`)
        .class(styles.split)
        .children(
          h.div.class(styles.unique).attr('style', `width:${String(uniqueShare)}%`),
          h.div.class(styles.shared).attr('style', `width:${String(100 - uniqueShare)}%`),
        ),
      h.div
        .class(styles.roles)
        .children(
          `checkout ${bytes(thread.roles.checkout)} · dependencies ${bytes(thread.roles.dependencies)} · scratch ${bytes(thread.roles.scratch)} · artifacts ${bytes(thread.roles.artifacts)}`,
        ),
      h.div.class(styles.facts).children(
        thread.blocked === null
          ? h.span.children(`last write ${minutesAgo(thread.lastWriteAt)} · ${thread.sharedBytes === 0 ? 'nothing shared' : `${bytes(thread.sharedBytes)} shared`}`)
          : h.span.attr('data-disk-blocked', '').children(`blocked: ${thread.blocked}`),
        thread.blocked === null
          ? Button(h, { props: { type: 'button', disabled: model.busy }, onPress: DiskMessage.ClickedPreview({ kind: 'thread-workspace', id: thread.thread }) })
              .attr('data-disk-action', 'preview')
              .class(buttonClasses.secondarySm)
              .children('Preview…')
          : h.span.class(styles.never).children('reclaim once it is idle'),
      ),
    )
})

const receiptView = DiskDef.fragment((h, model: DiskModel) => {
  const receipt = model.receipt
  if (receipt === null) return h.div
  return h.div
    .attr('data-disk-receipt', '')
    .class(styles.receipt)
    .children(
      h.div
        .class(styles.receiptHead)
        .children(h.span.children('Reclaim receipt'), h.span.class(styles.facts).children(`${bytes(receipt.expectedFreeBytes)} frees · ${bytes(receipt.staysSharedBytes)} stays shared`)),
      receipt.items.length === 0
        ? h.p.class(panelClasses.note).children('Nothing in this selection can be reclaimed right now.')
        : h.ul
            .class(panelClasses.list)
            .children(
              ...receipt.items.map(item =>
                h.li.key(item.id).class(styles.row).children(
                  h.span.class(styles.title).children(item.label),
                  h.span.class(styles.facts).children(
                    `${bytes(item.uniqueBytes)} frees now · ${bytes(item.sizeBytes)} total`,
                    item.rebuild === null ? 'permanent; its work must be integrated first' : `regenerable: ${item.rebuild}`,
                  ),
                ),
              ),
            ),
      receipt.skipped.length === 0
        ? []
        : h.ul
            .attr('data-disk-skipped', '')
            .class(panelClasses.list)
            .children(
              ...receipt.skipped.map(item =>
                h.li.key(item.id).class(styles.row).children(h.span.class(styles.title).children(item.label), h.span.class(styles.facts).children(`${item.detail} — ${item.action ?? 'cannot be reclaimed now'}`)),
              ),
            ),
      h.div.class(styles.facts).children(
        receipt.stale ? h.span.class(styles.never).children('These numbers are stale: rescan before you reclaim.') : h.span,
        receipt.items.length === 0
          ? h.span
          : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: DiskMessage.ClickedReclaim() })
              .attr('data-disk-action', 'reclaim')
              .class(buttonClasses.danger)
              .children(`Reclaim ${bytes(receipt.expectedFreeBytes)}`),
        Button(h, { props: { type: 'button' }, onPress: DiskMessage.Cancelled() }).attr('data-disk-action', 'cancel').class(buttonClasses.secondarySm).children('Cancel'),
      ),
    )
})

export const DiskNoDeps = DiskDef.make({
  init: $ => $.set({ usage: null, receipt: null, notice: '', error: '', busy: false }).run(LoadUsage.make()),
  update: {
    Loaded: ($, { usage }) => $.evolve({ usage, busy: false, error: '' }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    ClickedScan: $ => $.evolve({ busy: true, notice: '', error: '' }).run(Scan.make()),
    Scanned: ($, { state }) => $.evolve({ notice: state === 'queued' ? 'A walk started; these numbers stay until it lands.' : `The walk is ${state}.` }).run(LoadUsage.make()),
    ClickedPreview: ($, { kind, id }) => $.evolve({ busy: true, receipt: null, error: '' }).run(Preview.make({ kind, id })),
    Previewed: ($, { receipt }) => $.evolve({ receipt, busy: false, error: '' }),
    Cancelled: $ => $.evolve({ receipt: null, busy: false }),
    ClickedReclaim: $ => {
      const receipt = $.model.receipt
      if (receipt === null) return $.evolve({})
      return $.evolve({ busy: true, error: '' }).run(
        AskReclaim.make({
          title: `Reclaim ${bytes(receipt.expectedFreeBytes)}?`,
          body: `${String(receipt.items.length)} item(s) are removed permanently, each through the operation that owns it. Every byte shown as shared stays with what still holds it.`,
          confirmLabel: 'Reclaim',
        }),
      )
    },
    Confirmed: $ => {
      const receipt = $.model.receipt
      if (receipt === null) return $.evolve({ busy: false })
      const kind = receipt.kind === 'store-prune' ? ('store-prune' as const) : ('thread-workspace' as const)
      return $.evolve({ busy: true, error: '' }).run(
        Reclaim.make({ kind, ids: receipt.items.map(item => item.id), expectedFreeBytes: receipt.expectedFreeBytes }),
      )
    },
    Reclaimed: ($, { result }) =>
      $.evolve({
        receipt: null,
        busy: false,
        notice: `Freed ${bytes(result.freedBytes)} of ${bytes(result.promisedBytes)} promised${result.failed.length === 0 ? '' : `; ${String(result.failed.length)} item(s) refused`}.`,
        error: result.failed[0]?.hint ?? '',
      }).run(LoadUsage.make()),
  },
  view: (h, model) => {
    const usage = model.usage
    if (usage === null)
      return h.section
        .attr('data-disk-panel', '')
        .attr('aria-busy', String(model.busy))
        .attr('data-panel-page', '')
        .class(panelClasses.pageLane)
        .children(
          PanelParts.header(h, { title: 'Storage', subtitle: 'What the threads and the shared caches cost, and what reclaiming them would free.' }),
          model.error === ''
            ? h.p.attr('data-disk-loading', '').class(panelClasses.note).children('Reading the last walk…')
            : h.p.attr('data-disk-error', '').attr('role', 'alert').class(panelClasses.error).children(model.error),
        )
    const usedPercent = usage.volume.totalBytes === 0 ? 0 : Math.round(((usage.volume.totalBytes - usage.volume.availableBytes) / usage.volume.totalBytes) * 100)
    const floorPercent = usage.volume.totalBytes === 0 ? 0 : (usage.volume.floorBytes / usage.volume.totalBytes) * 100
    return h.section
      .attr('data-disk-panel', '')
      .attr('aria-busy', String(model.busy))
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane)
      .children(
        PanelParts.header(h, { title: 'Storage', subtitle: 'What the threads and the shared caches cost, and what reclaiming them would free.' }),
        h.div.class(styles.volume).children(
          h.div
            .attr('role', 'img')
            .attr('aria-label', `${bytes(usage.volume.availableBytes)} free of ${bytes(usage.volume.totalBytes)}`)
            .class(styles.bar)
            .children(h.div.class(styles.used).attr('style', `width:${String(usedPercent)}%`), h.div.class(styles.tick).attr('style', `left:${String(Math.max(0, 100 - floorPercent))}%`)),
          h.div.class(styles.facts).children(
            h.span.children(`${bytes(usage.volume.availableBytes)} free of ${bytes(usage.volume.totalBytes)}`),
            h.span.children(`warn below ${bytes(usage.volume.floorBytes)}`),
            h.span.children(`walk ${minutesAgo(usage.scan.at)} · ${usage.scan.accuracy}`),
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: DiskMessage.ClickedScan() }).attr('data-disk-action', 'scan').class(buttonClasses.secondarySm).children('Rescan'),
          ),
          usage.scan.uncertainty === null ? h.span : h.span.class(styles.roles).children(usage.scan.uncertainty),
          usage.scan.errors.length === 0 ? h.span : h.span.class(styles.roles).children(usage.scan.errors.map(error => `${error.path}: ${error.reason}`).join(' · ')),
        ),
        model.error === '' ? h.span : h.p.attr('data-disk-error', '').attr('role', 'alert').class(panelClasses.error).children(model.error),
        model.notice === '' ? h.span : h.p.attr('data-disk-notice', '').attr('role', 'status').class(panelClasses.note).children(model.notice),
        h.h2.class(panelClasses.sectionTitle).children(`Threads (${String(usage.threads.length)})`),
        usage.threads.length === 0
          ? h.p
              .attr('data-disk-empty', '')
              .class(panelClasses.note)
              .children(
                usage.roots.length === 0
                  ? 'No root is measured yet. A thread workspace appears here after its first turn, or add a folder with `mao disk roots add`.'
                  : 'Every measured root belongs to something else: the shared caches are below.',
              )
          : h.ul.attr('data-disk-threads', '').class(panelClasses.list).children(...usage.threads.map(thread => threadRow(h, model, thread))),
        h.h2.class(panelClasses.sectionTitle).children('Shared stores'),
        usage.stores.length === 0
          ? h.p.class(panelClasses.note).children('No shared cache is measured on this machine.')
          : h.ul
              .attr('data-disk-stores', '')
              .class(panelClasses.list)
              .children(
                ...usage.stores.map(store =>
                  h.li.key(store.id).class(styles.row).attr('data-disk-store', store.id).children(
                    h.div.class(styles.head).children(h.span.class(styles.title).children(store.label), h.span.class(styles.facts).children(bytes(store.sizeBytes))),
                    h.span.class(styles.roles).children(store.hint),
                    h.div.class(styles.facts).children(
                      Button(h, { props: { type: 'button', disabled: model.busy }, onPress: DiskMessage.ClickedPreview({ kind: 'store-prune', id: store.id }) })
                        .attr('data-disk-action', 'preview-store')
                        .class(buttonClasses.secondarySm)
                        .children('Preview prune…'),
                    ),
                  ),
                ),
              ),
        usage.unattributed.length === 0
          ? h.span
          : h.div.children(
              h.h2.class(panelClasses.sectionTitle).children('Unattributed'),
              h.ul
                .attr('data-disk-unattributed', '')
                .class(panelClasses.list)
                .children(
                  ...usage.unattributed.map(row =>
                    h.li.key(row.path).class(styles.row).children(h.span.class(styles.title).children(row.label), h.span.class(styles.facts).children(`${bytes(row.sizeBytes)} · ${row.hint}`)),
                  ),
                ),
            ),
        receiptView(h, model),
        usage.ledger.length === 0
          ? h.span
          : h.div.children(
              h.h2.class(panelClasses.sectionTitle).children('Last reclaims'),
              h.ul
                .attr('data-disk-ledger', '')
                .class(panelClasses.list)
                .children(
                  ...usage.ledger.map(row =>
                    h.li.key(`${String(row.at)}-${row.kind}`).class(styles.facts).children(
                      `${minutesAgo(row.at)}: ${row.kind}, ${String(row.items)} item(s), promised ${bytes(row.promisedBytes)}, freed ${bytes(row.freedBytes)}`,
                    ),
                  ),
                ),
            ),
      )
  },
})

export const DiskEvents = IslandEvents

export const Disk = DiskNoDeps.pipe(
  Component.provide([LoadUsage.layer, Scan.layer, Preview.layer, Reclaim.layer, AskReclaim.layer.pipe(Layer.provide(PageDialog.layer))], { local: true }),
)

export default { component: Disk, events: DiskEvents } satisfies IslandModule

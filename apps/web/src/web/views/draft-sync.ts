import { draftMetaName, draftsUpdate, draftsWatch, draftTextName, draftTitleKey, type DraftSummary } from '@maocode/drafts/contracts'
import type { TransportClient } from '@maocode/transport/client'
import { Effect, Result, Stream } from 'effect'
import { Base64 } from 'effect/encoding'
import * as Y from 'yjs'
import { describeError } from '../errors.ts'

/**
 * One shared draft bound to a text field: a Yjs document fed by `drafts.watch` and fed back with `drafts.update`. This
 * module is its own chunk, loaded by the editor's Mount, so Yjs never reaches the first load.
 *
 * Smoothness rules (plans/17 DR1, the user's "if it works and is smooth"):
 * 1. Typing never waits on the network: the field is uncontrolled, each input is diffed into the document at once, and
 *    the deltas go out one request at a time, merged while one is in flight (`Y.mergeUpdates`).
 * 2. A remote edit keeps the caret where the person left it: the selection is held as Yjs relative positions across
 *    the update, so text inserted before the caret pushes it along instead of the caret jumping.
 * 3. An IME composition is never interrupted: remote text waits for `compositionend`.
 * 4. An edit that echoes back from the server is a no-op (Yjs updates are idempotent), so the field is not rewritten.
 */

/** Marks the transactions that came from the server, so they are not sent back. */
const remote = Symbol('remote')

export type DraftSyncEvent =
  | { readonly _tag: 'Synced'; readonly title: string; readonly characters: number; readonly seq: number; readonly draft: DraftSummary | undefined }
  | { readonly _tag: 'Saving'; readonly saving: boolean }
  | { readonly _tag: 'Failed'; readonly message: string }
  | { readonly _tag: 'Removed' }

/** The one edit that turns `before` into `after`: a common prefix and suffix around one replaced span. */
export const textDiff = (before: string, after: string) => {
  let start = 0
  const shorter = Math.min(before.length, after.length)
  while (start < shorter && before.charCodeAt(start) === after.charCodeAt(start)) start += 1
  let end = 0
  while (end < shorter - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end += 1
  return { index: start, remove: before.length - start - end, insert: after.slice(start, after.length - end) }
}

const decodeBytes = (base64: string) => Result.getOrUndefined(Base64.decode(base64))

/**
 * Runs until interrupted (the field left the page): follows the draft, applies remote edits to the fields, sends local
 * ones. `emit` reports what the editor's header shows.
 */
export const bindDraft = (options: {
  readonly client: TransportClient
  readonly draftId: string
  readonly field: HTMLTextAreaElement
  readonly titleField: HTMLInputElement | null
  readonly emit: (event: DraftSyncEvent) => void
}) =>
  Effect.gen(function* () {
    const { client, draftId, field, titleField, emit } = options
    const doc = new Y.Doc()
    const text = doc.getText(draftTextName)
    const meta = doc.getMap<unknown>(draftMetaName)
    const titleOf = () => {
      const value = meta.get(draftTitleKey)
      return typeof value === 'string' ? value : ''
    }
    let composing = false
    let refreshAfterComposition = false

    /** The field shows the document, the caret kept at the same place in the text around it. */
    const refreshField = (anchors: ReadonlyArray<Y.RelativePosition> | undefined) => {
      if (composing) {
        refreshAfterComposition = true
        return
      }
      const value = text.toString()
      if (field.value !== value) {
        const focused = globalThis.document.activeElement === field
        field.value = value
        if (focused && anchors !== undefined) {
          const [start, end] = anchors.map(anchor => Y.createAbsolutePositionFromRelativePosition(anchor, doc)?.index ?? value.length)
          field.setSelectionRange(start ?? value.length, end ?? value.length, field.selectionDirection ?? 'none')
        }
      }
      if (titleField !== null && globalThis.document.activeElement !== titleField && titleField.value !== titleOf()) titleField.value = titleOf()
    }

    /**
     * The selection as positions that stick to the character on their left (`assoc -1`): text another person types at
     * the caret lands after it, so two people typing at the same spot each keep their own words together.
     */
    const caretAnchors = () => [field.selectionStart, field.selectionEnd].map(index => Y.createRelativePositionFromTypeIndex(text, index, -1))

    /** Applies the server's bytes, holding the selection as relative positions across them. */
    const applyRemote = (base64: string) => {
      const bytes = decodeBytes(base64)
      if (bytes === undefined) return emit({ _tag: 'Failed', message: 'the server sent a draft update this page cannot read; reload the page' })
      const anchors = field.value === text.toString() ? caretAnchors() : undefined
      Y.applyUpdate(doc, bytes, remote)
      refreshField(anchors)
    }

    // Local edits: one request in flight; what is typed meanwhile is merged into the next one.
    let pending: Array<Uint8Array> = []
    let inFlight = false
    const flush = (): void => {
      if (inFlight || pending.length === 0) return
      const merged = pending.length === 1 ? pending[0] : Y.mergeUpdates(pending)
      pending = []
      if (merged === undefined) return
      inFlight = true
      emit({ _tag: 'Saving', saving: true })
      Effect.runFork(
        client.invoke(draftsUpdate, { draftId, update: Base64.encode(merged) }).pipe(
          Effect.match({
            onFailure: error => {
              // Kept for the next try: the edit is in the document, only its delivery failed.
              pending = [merged, ...pending]
              emit({ _tag: 'Failed', message: `${describeError(error)}; your text is kept and is sent with your next edit` })
            },
            onSuccess: () => emit({ _tag: 'Saving', saving: pending.length > 0 }),
          }),
          Effect.ensuring(
            Effect.sync(() => {
              inFlight = false
              flush()
            }),
          ),
        ),
      )
    }
    doc.on('update', (update, origin) => {
      if (origin === remote) return
      pending.push(update)
      flush()
    })

    const onInput = () => {
      const diff = textDiff(text.toString(), field.value)
      if (diff.remove === 0 && diff.insert === '') return
      doc.transact(() => {
        if (diff.remove > 0) text.delete(diff.index, diff.remove)
        if (diff.insert !== '') text.insert(diff.index, diff.insert)
      })
    }
    const onTitle = () => {
      const next = titleField?.value.trim() ?? ''
      if (next !== '' && next !== titleOf()) doc.transact(() => meta.set(draftTitleKey, next))
    }
    const onCompositionStart = () => {
      composing = true
    }
    const onCompositionEnd = () => {
      composing = false
      onInput()
      if (refreshAfterComposition) {
        refreshAfterComposition = false
        refreshField(caretAnchors())
      }
    }
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        field.addEventListener('input', onInput)
        field.addEventListener('compositionstart', onCompositionStart)
        field.addEventListener('compositionend', onCompositionEnd)
        titleField?.addEventListener('change', onTitle)
      }),
      () =>
        Effect.sync(() => {
          field.removeEventListener('input', onInput)
          field.removeEventListener('compositionstart', onCompositionStart)
          field.removeEventListener('compositionend', onCompositionEnd)
          titleField?.removeEventListener('change', onTitle)
          doc.destroy()
        }),
    )

    yield* client.stream(draftsWatch, { draftId }).pipe(
      Stream.runForEach(event =>
        Effect.sync(() => {
          switch (event._tag) {
            case 'Snapshot':
              applyRemote(event.state)
              field.readOnly = false
              return emit({ _tag: 'Synced', title: titleOf() || event.draft.title, characters: text.length, seq: event.seq, draft: event.draft })
            case 'Updated':
              applyRemote(event.update)
              return emit({ _tag: 'Synced', title: event.title, characters: text.length, seq: event.seq, draft: undefined })
            case 'Removed':
              field.readOnly = true
              return emit({ _tag: 'Removed' })
          }
        }),
      ),
      Effect.catch(error => Effect.sync(() => emit({ _tag: 'Failed', message: `${describeError(error)}; reopen the draft to follow it again` }))),
    )
  })

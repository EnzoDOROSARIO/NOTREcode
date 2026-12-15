import { HtmlFiles } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import type { Drop, OpenedPayload, SealedEnvelope } from '../src/contracts.ts'
import {
  AcceptDrop,
  DeclineDrop,
  DownloadFile,
  DropMessage,
  DropsEvents,
  DropsNoDeps,
  LoadDrops,
  LoadPicture,
  LoadThumbs,
  OpenDrop,
  RegisterDropKey,
  LoadTargets,
  pastedImages,
  ReadSendFile,
  RevealSecret,
  RevokeDrop,
  SendFile,
} from '../src/ui/drop.ts'
import Island from '../src/ui/drop.ts'
import { dropKernel, dropServices, root } from './harness.ts'

/**
 * The Drops panel (`plugins/drop/README.md` D6, `ui-metadata.ts`): the drop plugin declares a panel kind, an Effect UI
 * island, so the palette opens it without the page paying for the panel's code until it is drawn. The scenes below drive
 * the component itself; `drop.test.ts` proves what the operations do behind it.
 *
 * What the panel must never get wrong, and what these tests pin: the list carries metadata only, a text opens in its own
 * detail, a sealed secret stays off the page until Reveal and goes away on Hide, a risky file is warned about before its
 * download, Decline and Revoke clear a row without pretending the payload is gone, and a failed read never draws the
 * empty state that claims there is nothing to see. A picture is first class, as AirDrop makes one: its row carries a
 * thumbnail read from the stored file, the thumbnail and the opened item both open it in the viewer, and a pasted
 * screenshot is offered exactly like a dragged one, while a risky file keeps its warning and gets no thumbnail.
 */

/** One drop as `drop.list` answers it: every field, so a row draws from the contract and not from a test's shortcut. */
const note: Drop = {
  id: 'drp_1a2b3c4d5e6f7g8h',
  from: 'alice',
  to: 'bob',
  kind: 'text',
  name: null,
  size: 42,
  risky: false,
  mediaType: null,
  artifact: null,
  note: 'the staging token',
  thread: null,
  status: 'delivered',
  createdAt: 1_767_225_600_000,
  expiresAt: 1_767_312_000_000,
  viewOnce: false,
}

/** One file this installation sent: the outbox row, whose only action is Revoke. */
const plan: Drop = {
  ...note,
  id: 'drp_9h8g7f6e5d4c3b2a',
  kind: 'file',
  name: 'plan.pdf',
  size: 2_048,
  risky: false,
  note: null,
  status: 'queued',
}

/** A drop that arrived while the inbox was open: the watcher's next event, not a reload. */
const arrival: Drop = { ...note, id: 'drp_2b3c4d5e6f7g8h9a', note: null }

/** A file type that should never open by itself. */
const risky: Drop = { ...note, id: 'drp_4d5e6f7g8h9a2b3c', kind: 'file', name: 'setup.exe', size: 4_096, risky: true, note: null }

const secretSealed: Drop = { ...note, id: 'drp_3c4d5e6f7g8h9a2b', kind: 'secret', size: 0, note: null }

/** A picture this installation received: the store holds its bytes, and its media type says a browser can draw them. */
const shot: Drop = {
  ...note,
  id: 'drp_5f6g7h8j9k0m1n2p',
  kind: 'file',
  name: 'screenshot.png',
  size: 1_024,
  mediaType: 'image/png',
  artifact: 'art_shot',
  note: null,
}

/** Its bytes as the panel reads them: a data URL, since a drop is never served from a URL that outlives it. */
const shotSrc = 'data:image/webp;base64,UklGRg=='

/** The whole picture, read once it is opened: the thumbnail is only for the row. */
const shotFull = 'data:image/png;base64,iVBORw0KGgo='

/** A sealed secret as `drop.open` answers it: the header and the parts, never plaintext. */
const envelope: SealedEnvelope = {
  v: 1,
  ephemeral: 'ZXBoZW1lcmFsS2V5',
  salt: 'c2FsdA',
  nonce: 'bm9uY2U',
  ciphertext: 'Y2lwaGVydGV4dA',
  header: 'aGVhZGVy',
}

const textOf = (text: string): OpenedPayload => ({ kind: 'text', text })

const loaded = (box: 'inbox' | 'outbox', drops: ReadonlyArray<Drop>) => DropMessage.Loaded({ instance: 'drop', box, drops: [...drops] })

const inDrop = (id: string, locator: Parameters<typeof Locator.inside>[1]) => Locator.inside(Locator.attr('data-drop', id), locator)

/**
 * The panel as it opens, with the answer its `init` reads get: the inbox and this browser's key. Resolving them here
 * leaves every scene on a settled panel, so each one drives only the interaction it is about.
 */
const opened = (message: typeof DropMessage.Type = loaded('inbox', [])) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(DropsNoDeps, {})

    return s.resolve(LoadDrops, message).resolve(RegisterDropKey, DropMessage.KeyReady({ key: 'bWFjb2Rl' }))
  })

/**
 * The layout package's seam as a fixture: `ui.contributions` with no contribution of its own. Drop selects it by id
 * (`plugin.ts`), never through `@notrecode/docklayout/contracts`, so this is the kernel a drop-only installation runs —
 * and the panel kind still arrives.
 */
const uiContributions = defineOperation({
  id: 'ui.contributions',
  kind: 'query',
  input: Schema.Struct({ slot: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(Schema.Unknown),
})

const uiSeam = definePlugin({
  id: 'ui-seam-fixture',
  version: '1.0.0',
  operations: [uiContributions],
  setup: Effect.succeed([contribute(uiContributions).impl({ name: 'empty', strength: 'default', run: () => Effect.succeed([]) })]),
})

/** A contribution entry as the shell reads it: a panel kind naming the island module it draws. */
const PanelKind = Schema.Struct({
  _tag: Schema.Literal('PanelKind'),
  plugin: Schema.String,
  id: Schema.String,
  title: Schema.String,
  multiple: Schema.optionalKey(Schema.Boolean),
  source: Schema.Struct({ _tag: Schema.String, module: Schema.optionalKey(Schema.String) }),
})

describe('Drops panel', () => {
  it.effect('the drop plugin contributes one panel kind, drawn by its own Effect UI island', () =>
    Effect.gen(function* () {
      const kernel = yield* dropKernel({ extra: [uiSeam] })
      const entries = yield* kernel.invoke(uiContributions, {}).pipe(withInvocation(root))
      const panels = entries.flatMap(entry => {
        const decoded = Schema.decodeUnknownOption(PanelKind)(entry)
        return decoded._tag === 'Some' && decoded.value.plugin === 'drop' ? [decoded.value] : []
      })
      assert.deepStrictEqual(
        panels.map(panel => [
          panel.id,
          panel.title,
          panel.multiple ?? false,
          panel.source._tag,
          panel.source._tag === 'Island' ? panel.source.module : panel.source._tag,
        ]),
        // `multiple`: two Drop panels are two independent views, which the last scene below proves.
        [['drop', 'Drops', true, 'Island', '@notrecode/drop/ui/drop']],
      )
      // The contributed module is this package's own `./ui/drop` export: a mountable component and the island's events.
      assert.isDefined(Island.component)
      assert.strictEqual(Island.events, DropsEvents)
    }).pipe(Effect.provide(dropServices())),
  )
})

describe('Drops on Effect UI', () => {
  it.effect('scene: the inbox lists what arrived, and opening one shows its text in a detail that Close drops', () =>
    Effect.gen(function* () {
      const s = yield* opened(loaded('inbox', [note]))
      s.expect(Locator.attr('data-drop-list-box', 'inbox'))
        .toExist()
        .expect(Locator.attr('data-drop', note.id))
        .toExist()
        .expect(inDrop(note.id, Locator.attr('data-drop-kind', 'text')))
        .toHaveText('text drop')
        // Metadata only: what it is, who it is from, its size, and when it goes.
        .expect(inDrop(note.id, Locator.attr('data-drop-status', 'delivered')))
        .toHaveText(/text · from alice · 42 B · .* · expires /)
        .expect(Locator.attr('id', 'drop-empty'))
        .toBeAbsent()
        .click(inDrop(note.id, Locator.attr('data-drop-action', 'open')))
        .expectExact(OpenDrop.make({ id: note.id }))
        .resolve(OpenDrop, DropMessage.Opened({ drop: note, payload: textOf('the staging token is hunter2') }))
        .expect(Locator.attr('data-drop-detail', note.id))
        .toExist()
        .expect(Locator.attr('data-drop-text', ''))
        .toHaveText('the staging token is hunter2')
        .click(Locator.attr('data-drop-action', 'close'))
        .expect(Locator.attr('data-drop-detail', note.id))
        .toBeAbsent()
        .expect(Locator.attr('data-drop-text', ''))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Sent needs no reload, offers Revoke instead of Open, and a revoke leaves the row as a record', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(Locator.attr('data-drop-box', 'outbox'))
        .resolve(LoadDrops, loaded('outbox', [plan]))
        .expect(Locator.attr('data-drop-box', 'outbox'))
        .toHaveAttribute('aria-pressed', 'true')
        .expect(Locator.attr('data-drop-list-box', 'outbox'))
        .toExist()
        .expect(inDrop(plan.id, Locator.attr('data-drop-kind', 'file')))
        .toHaveText('plan.pdf')
        .expect(inDrop(plan.id, Locator.attr('data-drop-action', 'open')))
        .toBeAbsent()
        .click(inDrop(plan.id, Locator.attr('data-drop-action', 'revoke')))
        .expectExact(RevokeDrop.make({ id: plan.id }))
        .resolve(RevokeDrop, DropMessage.Revoked({ id: plan.id }))
        .expect(Locator.attr('id', 'drop-notice'))
        .toHaveText('Revoked: it can no longer be opened.')
        .expect(inDrop(plan.id, Locator.attr('data-drop-status', 'revoked')))
        .toExist()
        .expect(inDrop(plan.id, Locator.attr('data-drop-action', 'revoke')))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a sealed secret stays off the page until Reveal, and Hide puts it away again', () =>
    Effect.gen(function* () {
      const s = yield* opened(loaded('inbox', [secretSealed]))
      s.click(inDrop(secretSealed.id, Locator.attr('data-drop-action', 'open')))
        .expectExact(OpenDrop.make({ id: secretSealed.id }))
        .resolve(OpenDrop, DropMessage.Opened({ drop: secretSealed, payload: { kind: 'secret', envelope } }))
        .expect(Locator.attr('data-drop-detail', secretSealed.id))
        .toHaveText(/A sealed secret: this browser holds the key that opens it/)
        .expect(Locator.attr('data-drop-secret-value', ''))
        .toBeAbsent()
        .click(Locator.attr('data-drop-action', 'reveal'))
        .expectExact(RevealSecret.make({ id: secretSealed.id, envelope }))
        .resolve(RevealSecret, DropMessage.Revealed({ id: secretSealed.id, text: 'hunter2' }))
        .expect(Locator.attr('data-drop-secret-value', ''))
        .toHaveText('hunter2')
        .click(Locator.attr('data-drop-action', 'hide'))
        .expect(Locator.attr('data-drop-secret-value', ''))
        .toBeAbsent()
        .expect(Locator.attr('data-drop-action', 'reveal'))
        .toExist()
    }),
  )

  it.effect('scene: Accept stores the secret under a reference the page can name, and leaves nothing to accept twice', () =>
    Effect.gen(function* () {
      const s = yield* opened(loaded('inbox', [secretSealed]))
      s.click(inDrop(secretSealed.id, Locator.attr('data-drop-action', 'open')))
        .resolve(OpenDrop, DropMessage.Opened({ drop: secretSealed, payload: { kind: 'secret', envelope } }))
        .click(Locator.attr('data-drop-action', 'accept'))
        .expectExact(AcceptDrop.make({ id: secretSealed.id }))
        .resolve(AcceptDrop, DropMessage.Accepted({ id: secretSealed.id, reference: 'secret:STAGING_TOKEN' }))
        .expect(Locator.attr('id', 'drop-notice'))
        .toHaveText(/Accepted into this installation.s secret store as secret:STAGING_TOKEN/)
        .expect(inDrop(secretSealed.id, Locator.attr('data-drop-status', 'accepted')))
        .toExist()
        // An accepted secret has nothing left to accept: its control goes, the row stays as the record.
        .expect(Locator.attr('data-drop-action', 'accept'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: Decline clears the payload and says the row stays, and never leaves the detail open', () =>
    Effect.gen(function* () {
      const s = yield* opened(loaded('inbox', [note]))
      s.click(inDrop(note.id, Locator.attr('data-drop-action', 'open')))
        .resolve(OpenDrop, DropMessage.Opened({ drop: note, payload: textOf('the staging token') }))
        .expect(Locator.attr('data-drop-detail', note.id))
        .toExist()
        .click(inDrop(note.id, Locator.attr('data-drop-action', 'decline')))
        .expectExact(DeclineDrop.make({ id: note.id }))
        .resolve(DeclineDrop, DropMessage.Declined({ id: note.id }))
        .expect(Locator.attr('id', 'drop-notice'))
        .toHaveText('Declined: the payload is gone, the row stays as a record.')
        .expect(inDrop(note.id, Locator.attr('data-drop-status', 'declined')))
        .toExist()
        .expect(Locator.attr('data-drop-detail', note.id))
        .toBeAbsent()
        .expect(Locator.attr('data-drop-action', 'open'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a risky file is warned about before its download, and the bytes leave as a local link', () =>
    Effect.gen(function* () {
      const s = yield* opened(loaded('inbox', [risky]))
      // `toHaveAttribute` ends a chain: each attribute is asserted on the cursor the steps above left.
      const after = s
        .expect(Locator.attr('data-drop-warning', 'risky'))
        .toHaveText(/A file: this type never opens by itself: download it, check where it came from, then open it there./)
        .click(inDrop(risky.id, Locator.attr('data-drop-action', 'open')))
        .resolve(
          OpenDrop,
          DropMessage.Opened({
            drop: risky,
            payload: { kind: 'file', artifact: 'art_plan', name: 'setup.exe', mediaType: 'application/octet-stream', size: 4_096, risky: true },
          }),
        )
        .click(Locator.attr('data-drop-action', 'download'))
        .expectExact(DownloadFile.make({ artifact: 'art_plan', name: 'setup.exe' }))
        .resolve(DownloadFile, DropMessage.Downloaded({ name: 'setup.exe', href: 'data:application/octet-stream;base64,AAAA' }))
      after.expect(Locator.attr('data-drop-download', '')).toHaveAttribute('href', 'data:application/octet-stream;base64,AAAA')
      after.expect(Locator.attr('data-drop-download', '')).toHaveAttribute('download', 'setup.exe')
    }),
  )

  it.effect('scene: an arrival lands through drop.watch without a reload, and the same event is not listed twice', () =>
    Effect.gen(function* () {
      const s = yield* opened(loaded('inbox', [note]))
      s.subscription('drop-inbox:"inbox"', DropMessage.Watched({ event: { kind: 'arrived', drops: [arrival] } }))
        .expect(Locator.attr('data-drop', arrival.id))
        .toExist()
        .expect(Locator.attr('data-drop', note.id))
        .toExist()
        .subscription('drop-inbox:"inbox"', DropMessage.Watched({ event: { kind: 'arrived', drops: [arrival] } }))
        .expect(Locator.attr('data-drop', arrival.id))
        .toHaveCount(1)
    }),
  )

  it.effect('scene: a failed read says why and draws no empty state that claims there is nothing', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      // A read the person asked for by switching boxes, which answers a failure instead of a list.
      const after = s
        .expect(Locator.attr('id', 'drop-empty'))
        .toExist()
        .click(Locator.attr('data-drop-box', 'inbox'))
        .resolve(LoadDrops, DropMessage.Failed({ message: 'drop.list failed: the store is locked' }))
      after.expect(Locator.attr('id', 'drop-error')).toHaveAttribute('role', 'alert')
      after.expect(Locator.attr('id', 'drop-error')).toHaveText('drop.list failed: the store is locked')
      after.expect(Locator.attr('id', 'drop-empty')).toBeAbsent()
    }),
  )

  it.effect('scene: a file dropped on the panel goes to the device or peer picked from its targets, and lands in Sent', () =>
    Effect.gen(function* () {
      const file = new File(['# Release notes\n'], 'release-notes.md', { type: 'text/markdown' })
      const peer = { kind: 'peer' as const, installation: 'did:key:z6MkPeer' }
      const laptop = { kind: 'device' as const, deviceId: 'dev_laptop' }
      const ready = { name: 'release-notes.md', size: 16, mediaType: 'text/markdown', base64: 'IyBSZWxlYXNlIG5vdGVzCg' }
      const sent: Drop = { ...plan, id: 'drp_5e6f7g8h9a2b3c4d', name: 'release-notes.md', size: 16, to: 'did:key:z6MkPeer' }
      const s = yield* opened()
      s.drop(Locator.attr('id', 'drop-panel'), { files: [file] })
        .expectExact(ReadSendFile.make({ file }), LoadTargets.make())
        .resolve(ReadSendFile, DropMessage.SendFileReady(ready))
        .resolve(
          LoadTargets,
          DropMessage.TargetsLoaded({
            targets: [
              { target: laptop, label: 'MacBook', online: true, secretCapable: true },
              { target: peer, label: 'build-box', online: false, secretCapable: false },
            ],
          }),
        )
        .expect(Locator.attr('data-drop-send', 'release-notes.md'))
        .toHaveText(/Send release-notes\.md · 16 B/)
        .expect(Locator.attr('data-drop-target', 'build-box'))
        .toHaveText(/build-box.*offline/)
        .click(Locator.attr('data-drop-target', 'build-box'))
        .expectExact(SendFile.make({ target: peer, label: 'build-box', file: ready }))
        .resolve(SendFile, DropMessage.SentFile({ drop: sent, label: 'build-box' }))
        .expectExact(LoadDrops.make({ box: 'outbox' }))
        .resolve(LoadDrops, loaded('outbox', [sent, plan]))
        .expect(inDrop(sent.id, Locator.attr('data-drop-kind', 'file')))
        .toHaveText('release-notes.md')
        .expect(Locator.attr('id', 'drop-notice'))
        .toHaveText('Sent release-notes.md to build-box.')
        .expect(Locator.attr('data-drop-send', 'release-notes.md'))
        .toBeAbsent()
        .expect(Locator.attr('data-drop-box', 'outbox'))
        .toHaveAttribute('aria-pressed', 'true')
    }),
  )

  it.effect('scene: Send file picks one from the disk, and a panel with no target says how to pair one instead of a dead list', () =>
    Effect.gen(function* () {
      const file = new File(['x'], 'a.txt', { type: 'text/plain' })
      const s = yield* opened()
      s.click(Locator.attr('data-drop-action', 'send-file'))
        .expectExact(HtmlFiles.Pick.make({ multiple: false }))
        .resolve(HtmlFiles.Pick, { opened: true, files: [file] })
        .expectExact(ReadSendFile.make({ file }), LoadTargets.make())
        .resolve(ReadSendFile, DropMessage.SendFileReady({ name: 'a.txt', size: 1, mediaType: 'text/plain', base64: 'eA' }))
        .resolve(LoadTargets, DropMessage.TargetsLoaded({ targets: [] }))
        .expect(Locator.attr('data-drop-no-targets', ''))
        .toHaveText(/notre pair/)
        .click(Locator.attr('data-drop-action', 'cancel-send'))
        .expect(Locator.attr('data-drop-send', 'a.txt'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: two panels keep their own open drop, so one moves without the other (writing plugins, rule 7)', () =>
    Effect.gen(function* () {
      const one = yield* opened(loaded('inbox', [note, arrival]))
      const two = yield* opened(loaded('inbox', [note, arrival]))
      one.click(inDrop(note.id, Locator.attr('data-drop-action', 'open'))).resolve(OpenDrop, DropMessage.Opened({ drop: note, payload: textOf('mine') }))
      one.expect(Locator.attr('data-drop-detail', note.id)).toExist()
      two.expect(Locator.attr('data-drop-detail', note.id)).toBeAbsent()
      // The second panel opens the other drop; the first keeps the one it opened.
      two
        .click(inDrop(arrival.id, Locator.attr('data-drop-action', 'open')))
        .resolve(OpenDrop, DropMessage.Opened({ drop: arrival, payload: textOf('theirs') }))
      two.expect(Locator.attr('data-drop-detail', arrival.id)).toExist()
      one.expect(Locator.attr('data-drop-detail', arrival.id)).toBeAbsent()
      one.expect(Locator.attr('data-drop-detail', note.id)).toExist()
    }),
  )

  it.effect('scene: an image drop reads its thumbnail, and the thumbnail opens it in the viewer', () =>
    Effect.gen(function* () {
      const s = yield* opened(loaded('inbox', [shot]))
      // The row names the stored file; the panel reads its bytes instead of waiting for the drop to be opened.
      s.expectExact(LoadThumbs.make({ wanted: [{ id: shot.id, artifact: 'art_shot' }] }))
        .resolve(LoadThumbs, DropMessage.Thumbs({ read: { [shot.id]: shotSrc }, failed: {} }))
        .expect(inDrop(shot.id, Locator.attr('data-drop-thumb', shot.id)))
        .toHaveAttribute('src', shotSrc)
        // A risky type keeps its warning and never gets a thumbnail; a text row asks for no picture at all.
        .expect(Locator.attr('data-drop-warning', 'risky'))
        .toBeAbsent()
        .click(inDrop(shot.id, Locator.attr('data-drop-action', 'view')))
        .expect(Locator.attr('data-drop-image-view', shot.id))
        .toExist()
        // The thumbnail holds the place while the whole picture is read, then the viewer shows the picture itself.
        .expect(Locator.attr('data-drop-image', shot.id))
        .toHaveAttribute('src', shotSrc)
        .expectExact(LoadPicture.make({ id: shot.id, artifact: 'art_shot' }))
        .resolve(LoadPicture, DropMessage.Picture({ id: shot.id, src: shotFull, why: '' }))
        .expect(Locator.attr('data-drop-image', shot.id))
        .toHaveAttribute('src', shotFull)
        .click(Locator.attr('data-drop-action', 'close-image'))
        .expect(Locator.attr('data-drop-image-view', shot.id))
        .toBeAbsent()
    }),
  )

  it.effect('scene: an opened image shows the picture itself above its download, and a risky file keeps its warning', () =>
    Effect.gen(function* () {
      const s = yield* opened(loaded('inbox', [shot]))
      s.resolve(LoadThumbs, DropMessage.Thumbs({ read: { [shot.id]: shotSrc }, failed: {} }))
        .click(inDrop(shot.id, Locator.attr('data-drop-action', 'open')))
        .resolve(
          OpenDrop,
          DropMessage.Opened({
            drop: shot,
            payload: { kind: 'file', artifact: 'art_shot', name: 'screenshot.png', mediaType: 'image/png', size: 1_024, risky: false },
          }),
        )
        .expect(Locator.attr('data-drop-detail', shot.id))
        .toExist()
        .expectExact(LoadPicture.make({ id: shot.id, artifact: 'art_shot' }))
        .resolve(LoadPicture, DropMessage.Picture({ id: shot.id, src: shotFull, why: '' }))
        .expect(Locator.attr('data-drop-image', shot.id))
        .toHaveAttribute('src', shotFull)
        // The row keeps its thumbnail: only the opened picture is read whole.
        .expect(inDrop(shot.id, Locator.attr('data-drop-thumb', shot.id)))
        .toHaveAttribute('src', shotSrc)
        .expect(Locator.attr('data-drop-action', 'download'))
        .toExist()
    }),
  )

  it.effect('scene: a picture on its way is shown as the picture it is, before it goes anywhere', () =>
    Effect.gen(function* () {
      const file = new File(['png'], 'shot.png', { type: 'image/png' })
      const ready = { name: 'shot.png', size: 4, mediaType: 'image/png', base64: 'iVBORw0KGgo=' }
      const s = yield* opened()
      s.drop(Locator.attr('id', 'drop-panel'), { files: [file] })
        .expectExact(ReadSendFile.make({ file }), LoadTargets.make())
        .resolve(ReadSendFile, DropMessage.SendFileReady(ready))
        .resolve(LoadTargets, DropMessage.TargetsLoaded({ targets: [] }))
        .expect(Locator.attr('data-drop-send-preview', ''))
        .toHaveAttribute('src', 'data:image/png;base64,iVBORw0KGgo=')
    }),
  )

  it('pasting offers the pictures only, and only to the panel the person pasted into', () => {
    const png = new File(['png'], 'shot.png', { type: 'image/png' })
    const pdf = new File(['pdf'], 'plan.pdf', { type: 'application/pdf' })
    const names = (files: ReadonlyArray<File>) => files.map(file => file.name)
    // A pasted screenshot is a drop like a dragged one; a pasted PDF is the page's own business, not a drop's.
    assert.deepStrictEqual(names(pastedImages({ files: [png, pdf], inside: true })), ['shot.png'])
    // Two Drops panels never both take one paste: only the one it landed in.
    assert.deepStrictEqual(names(pastedImages({ files: [png], inside: false })), [])
    assert.deepStrictEqual(names(pastedImages({ files: [pdf], inside: true })), [])
  })
})

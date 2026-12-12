import { assert, describe, it } from '@effect/vitest'
import { artifactsGet, artifactsPut } from '@notrecode/artifacts/contracts'
import { configGet, configSet } from '@notrecode/config/contracts'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { hostingExport } from '../src/contracts.ts'
import { nodeFederationLayer } from '../src/platform.ts'
import { ResourceIds } from '../src/resources.ts'
import { startAgentInstallation } from './agent-installation.ts'

describe('a thread move carries what the thread references', () => {
  it.live(
    'the moved thread resolves its attachments and thread settings on the new host; a secret reference stays',
    () =>
      Effect.gen(function* () {
        const a = yield* startAgentInstallation({ name: 'a', turns: [], withConfig: true })
        const c = yield* startAgentInstallation({ name: 'c', turns: [], withConfig: true })
        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'move me' })
        const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
        const stored = yield* a.kernel.invoke(artifactsPut, { text: 'notes that must travel', name: 'notes.txt', thread: thread.id, pinned: true })
        yield* a.kernel.invoke(messagesSend, {
          thread: resource,
          parts: [
            { _tag: 'Text', text: 'see the notes' },
            { _tag: 'AttachmentRef', uri: stored.uri, mediaType: stored.mediaType },
          ],
        })
        yield* a.kernel.invoke(configSet, { key: 'agent-loop.defaultModel', value: 'scripted/other', scope: 'thread', thread: thread.id })
        yield* a.kernel.invoke(configSet, { key: 'agent-loop.defaultAgent', value: 'secret:AGENT_TOKEN', scope: 'thread', thread: thread.id })
        const to = { installation: c.did, url: c.url }

        const preview = yield* a.kernel.invoke(hostingExport, { resource, to })
        assert.deepInclude(preview, { _tag: 'Preview', messages: 1, attachments: 1, attachmentBytes: stored.size, settings: 1, credentialSettings: 1 })

        const moved = yield* a.kernel.invoke(hostingExport, { resource, to, confirm: true })
        assert.strictEqual(moved._tag, 'Exported')

        const onC = yield* c.kernel.invoke(messagesList, { thread: resource })
        const reference = onC.messages[0]?.parts.find(part => part._tag === 'AttachmentRef')
        assert.strictEqual(reference?._tag === 'AttachmentRef' ? reference.uri : '', stored.uri)
        const attachment = yield* c.kernel.invoke(artifactsGet, { id: stored.id, include: 'text' })
        assert.strictEqual(attachment.text, 'notes that must travel', 'the reference resolves on the new host')
        assert.isTrue(attachment.artifact.pinned, 'an attachment that was pinned on the source stays pinned')
        const model = yield* c.kernel.invoke(configGet, { key: 'agent-loop.defaultModel', thread: thread.id, project: null })
        assert.deepInclude(model.settings[0], { source: 'thread', value: 'scripted/other' })
        const agent = yield* c.kernel.invoke(configGet, { key: 'agent-loop.defaultAgent', thread: thread.id, project: null })
        assert.notStrictEqual(agent.settings[0]?.source, 'thread', 'a setting holding a secret reference stays on the source')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    // Boots two runtime installations (local profile, every built-in, sqlite files) and moves a thread between them.
    20_000,
  )

  it.live(
    'an unpinned attachment stays unpinned on the new host',
    () =>
      Effect.gen(function* () {
        const a = yield* startAgentInstallation({ name: 'a', turns: [] })
        const c = yield* startAgentInstallation({ name: 'c', turns: [] })
        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'loose notes' })
        const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
        const stored = yield* a.kernel.invoke(artifactsPut, { text: 'a tool output', name: 'shot.txt', thread: thread.id })
        assert.isFalse(stored.pinned, 'the source artifact is unpinned')
        yield* a.kernel.invoke(messagesSend, { thread: resource, parts: [{ _tag: 'AttachmentRef', uri: stored.uri, mediaType: stored.mediaType }] })

        const moved = yield* a.kernel.invoke(hostingExport, { resource, to: { installation: c.did, url: c.url }, confirm: true })
        assert.strictEqual(moved._tag, 'Exported')

        const attachment = yield* c.kernel.invoke(artifactsGet, { id: stored.id })
        assert.isFalse(attachment.artifact.pinned, 'the moved attachment keeps the source pinned state')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    // Boots two runtime installations and moves a thread between them.
    20_000,
  )

  it.live(
    'a thread setting the target does not know is listed in the preview and skipped, and the move proceeds',
    () =>
      Effect.gen(function* () {
        const a = yield* startAgentInstallation({ name: 'a', turns: [], withConfig: true })
        const c = yield* startAgentInstallation({ name: 'c', turns: [], withConfig: true, omitBuiltins: ['reviews'] })
        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'older target' })
        const resource = ResourceIds.of({ owner: a.did, thread: thread.id })
        yield* a.kernel.invoke(configSet, { key: 'reviews.mode', value: 'human', scope: 'thread', thread: thread.id })
        yield* a.kernel.invoke(configSet, { key: 'agent-loop.defaultModel', value: 'scripted/other', scope: 'thread', thread: thread.id })
        yield* a.kernel.invoke(messagesSend, { thread: resource, parts: [{ _tag: 'Text', text: 'move without reviews' }] })

        const preview = yield* a.kernel.invoke(hostingExport, { resource, to: { installation: c.did, url: c.url } })
        assert.deepInclude(preview, { _tag: 'Preview', messages: 1, settings: 1, unknownSettings: ['reviews.mode'] })
        assert.include(preview._tag === 'Preview' ? preview.hint : '', "won't move: unknown on target")

        const moved = yield* a.kernel.invoke(hostingExport, { resource, to: { installation: c.did, url: c.url }, confirm: true })
        assert.strictEqual(moved._tag, 'Exported')
        assert.deepStrictEqual(moved._tag === 'Exported' ? moved.unknownSettings : [], ['reviews.mode'])

        const onC = yield* c.kernel.invoke(messagesList, { thread: resource })
        assert.strictEqual(onC.messages.length, 1, 'the thread moved, only the unknown setting stayed behind')
        const model = yield* c.kernel.invoke(configGet, { key: 'agent-loop.defaultModel', thread: thread.id, project: null })
        assert.deepInclude(model.settings[0], { source: 'thread', value: 'scripted/other' })
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    // Boots two runtime installations and moves a thread between them.
    20_000,
  )
})

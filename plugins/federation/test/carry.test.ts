import { assert, describe, it } from '@effect/vitest'
import { artifactsGet, artifactsPut } from '@maocode/artifacts/contracts'
import { configGet, configSet } from '@maocode/config/contracts'
import { messagesList, messagesSend, threadsCreate } from '@maocode/threads/contracts'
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
        const model = yield* c.kernel.invoke(configGet, { key: 'agent-loop.defaultModel', thread: thread.id, project: null })
        assert.deepInclude(model.settings[0], { source: 'thread', value: 'scripted/other' })
        const agent = yield* c.kernel.invoke(configGet, { key: 'agent-loop.defaultAgent', thread: thread.id, project: null })
        assert.notStrictEqual(agent.settings[0]?.source, 'thread', 'a setting holding a secret reference stays on the source')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    // Boots two runtime installations (local profile, every built-in, sqlite files) and moves a thread between them.
    20_000,
  )
})

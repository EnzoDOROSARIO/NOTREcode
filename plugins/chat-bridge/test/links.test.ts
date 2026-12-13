import { assert, describe, it } from '@effect/vitest'
import type { ModelRequest } from '@notrecode/models/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { chatBridgeChannelsAdd, chatBridgeChannelsSet, chatBridgeLinksList, chatBridgeLinksVerdict } from '../src/index.ts'
import { serving, session } from './harness.ts'

const owner = 'discord-owner'
const timeout = 20_000
const post = {
  id: 'dump-1',
  place: 'channel-2',
  guild: 'guild-1',
  authorId: owner,
  authorName: 'owner',
  text: 'braindump: https://github.com/vercel/chat and <https://example.com/posts/agents-in-chat>.',
}

/**
 * The scripted scout: on the bridge's research request it records a verdict for each listed entry (adopt the first,
 * reject the second), then says it is done.
 */
const scout = (request: ModelRequest) => {
  const seen = JSON.stringify(request.messages)
  if (seen.includes('verdict-0')) return { text: ['done'] }
  const thread = /thread \\"([^\\]+)\\"/u.exec(seen)?.[1] ?? ''
  const entries = Array.from(seen.matchAll(/- (\d{4}-\d\d-\d\d-[a-z0-9-]+): /gu), match => match[1] ?? '')
  return {
    toolCalls: entries.map((entry, index) => ({
      id: `verdict-${index}`,
      name: 'chatBridge_links_verdict',
      params:
        index === 0
          ? { thread, entry, status: 'adopted', reason: 'the same seam our adapter needs', summary: 'A chat SDK: adopt its renderer.' }
          : { thread, entry, status: 'rejected', reason: 'not for us: a hosted service', summary: 'An article about hosted chat agents.' },
    })),
  }
}

const linksChannel = Effect.fnUntraced(function* (kernel: Parameters<Parameters<typeof session>[1]>[0]['kernel']) {
  const fs = yield* FileSystem.FileSystem
  const project = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-links-' })
  yield* serving(kernel)
  yield* kernel.invoke(chatBridgeChannelsAdd, { channels: ['channel-2'], mode: 'links' })
  yield* kernel.invoke(chatBridgeChannelsSet, { channel: 'channel-2', profile: 'scout', project })

  return project
})

const entriesIn = Effect.fnUntraced(function* (project: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = path.join(project, 'docs/inbox/links')
  const names = (yield* fs.readDirectory(directory)).toSorted()
  return yield* Effect.forEach(names, name => Effect.map(fs.readFileString(path.join(directory, name)), text => ({ name, text })))
})

describe('a links channel', () => {
  it.live(
    'tracks every link of an allowed post as an entry in the project, and the agent records a verdict on each, also a no',
    () =>
      session({ script: scout, agents: [{ id: 'scout', systemPrompt: 'You are the scout.', tools: ['chatBridge.links.verdict'] }] }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const project = yield* linksChannel(kernel)
          yield* chat.say(post)
          yield* chat.nextPost
          assert.include((yield* chat.nextPost).text, 'done')
          const entries = yield* entriesIn(project)
          assert.lengthOf(entries, 2)
          const [first, second] = entries.map(entry => entry.text)
          const chatSdk = [first, second].find(text => text?.includes('github.com/vercel/chat')) ?? ''
          const article = [first, second].find(text => text?.includes('example.com/posts/agents-in-chat')) ?? ''
          assert.include(chatSdk, '- Status: ✓ adopted')
          assert.include(chatSdk, '- Reason: the same seam our adapter needs')
          assert.include(chatSdk, 'A chat SDK: adopt its renderer.')
          assert.include(article, '- Status: ✗ rejected')
          assert.include(article, '- Reason: not for us: a hosted service')
          assert.match(entries[0]?.name ?? '', /^\d{4}-\d\d-\d\d-(github-com-vercel-chat|example-com-posts-agents-in-chat)\.md$/u)
          const listed = (yield* kernel.invoke(chatBridgeLinksList, {})).links.map(link => `${link.status} ${link.url}`)
          assert.sameMembers(listed, ['adopted https://github.com/vercel/chat', 'rejected https://example.com/posts/agents-in-chat'])
        }),
      ),
    timeout,
  )

  it.live(
    'keeps the pending entries when the agent records nothing, and refuses a verdict on an entry the thread did not track',
    () =>
      session({ script: () => ({ text: ['no tools here'] }), agents: [{ id: 'scout', systemPrompt: 'You are the scout.' }] }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          const project = yield* linksChannel(kernel)
          yield* chat.say(post)
          yield* chat.nextPost
          assert.include((yield* chat.nextPost).text, 'no tools here')
          const entries = yield* entriesIn(project)
          assert.lengthOf(entries, 2)
          for (const entry of entries) {
            assert.include(entry.text, '- Status: ○ idea')
            assert.include(entry.text, '- Reason: pending research')
          }
          const thread = (yield* kernel.invoke(chatBridgeLinksList, {})).links[0]?.thread ?? ''
          const refused = yield* kernel
            .invoke(chatBridgeLinksVerdict, { thread, entry: '../../etc/passwd', status: 'adopted', reason: 'x', summary: 'x' })
            .pipe(Effect.flip)
          assert.strictEqual(refused._tag, 'ChatBridgeRefused')
          assert.lengthOf(yield* entriesIn(project), 2, 'nothing else is written')
        }),
      ),
    timeout,
  )

  it.live(
    'a post without a link in a links channel is a plain mirrored thread; one with links and no repository says how to set one',
    () =>
      session({ script: () => ({ text: ['plain answer'] }) }, ({ kernel, chat }) =>
        Effect.gen(function* () {
          yield* serving(kernel)
          yield* kernel.invoke(chatBridgeChannelsAdd, { channels: ['channel-2'], mode: 'links' })
          yield* chat.say({ ...post, id: 'plain-1', text: 'just a thought, no link' })
          yield* chat.nextPost
          assert.include((yield* chat.nextPost).text, 'plain answer')
          assert.lengthOf((yield* kernel.invoke(chatBridgeLinksList, {})).links, 0)
          yield* chat.say({ ...post, id: 'dump-2' })
          yield* chat.nextPost
          assert.include((yield* chat.nextPost).text, 'chat-bridge channels set --channel channel-2 --project')
          assert.lengthOf((yield* kernel.invoke(chatBridgeLinksList, {})).links, 0, 'nothing is tracked without a repository')
        }),
      ),
    timeout,
  )
})

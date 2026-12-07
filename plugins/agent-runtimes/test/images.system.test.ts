import { assert, describe } from '@effect/vitest'
import { agentRun } from '@maocode/agent-loop'
import { Kernel } from '@maocode/kernel'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { live, messagesOf, spawns, textOf, withSession } from './harness.ts'

/** A 1×1 PNG: 70 bytes the artifact store recognizes by their signature. */
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

const decodeStored = Schema.decodeUnknownOption(Schema.Struct({ uri: Schema.String, size: Schema.Number }))

/** A thread whose person pasted a screenshot: stored as an artifact, attached by reference, as the composer does. */
const threadWithScreenshot = Effect.gen(function* () {
  const kernel = yield* Kernel
  const thread = yield* kernel.invoke(threadsCreate, { title: 'screenshot' })
  const stored = decodeStored(yield* kernel.invokeEncoded('artifacts.put', { base64: pixel, name: 'shot.png', thread: thread.id }))
  if (Option.isNone(stored)) return yield* Effect.die('artifacts.put answered an unexpected shape')
  yield* kernel.invoke(messagesSend, {
    thread: thread.id,
    parts: [
      { _tag: 'Text', text: 'what is wrong here?' },
      { _tag: 'AttachmentRef', uri: stored.value.uri, mediaType: 'image/png', name: 'shot.png', size: stored.value.size },
    ],
  })
  return thread.id
})

describe('pictures in an external turn', () => {
  live(
    'Claude Code receives a pasted screenshot as a stream-json image block, and its copy in the workspace is removed after the turn',
    () =>
      withSession('claude', dirs =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const threadId = yield* threadWithScreenshot
          const run = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
          assert.strictEqual(run.state, 'completed')
          const text = textOf(yield* messagesOf(threadId))
          assert.include(text, 'images:image/png/70')
          assert.include(text, '[image shot.png (image/png, 70 B): attached to this message]')
          assert.notInclude(text, 'vision_look')
          assert.isFalse(yield* fs.exists(path.join(dirs.workspace, '.tmp', 'maocode-images', run.runId)))
        }),
      ),
    spawns(1),
  )

  live(
    'a CLI that reads text only is told to look at the picture with vision_look',
    () =>
      withSession('copilot', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWithScreenshot
          const run = yield* kernel.invoke(agentRun, { threadId, agent: 'copilot', wait: true })
          assert.strictEqual(run.state, 'completed')
          assert.match(
            textOf(yield* messagesOf(threadId)),
            /\[attachment shot\.png \(image\/png, 70 B\), artifact:\S+: .*vision_look, call it with image "artifact:/,
          )
        }),
      ),
    spawns(1),
  )
})

import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import type { ExternalEvent } from '@notrecode/agent-runtime-contracts/events'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { claudeCodeProtocol } from '../src/protocols.ts'
import { readableEvents } from '../src/readable-events.ts'

/**
 * The conformance suite of plans/work/runtime-hardening.md §2.1 (R3), at the decode layer: every recorded `claude`
 * session (fixtures/claude-live, each naming its CLI version in its first record) goes through the protocol the turns
 * use. A newer CLI's capture is one more file here, no new code: its lines are all read (nothing counted as unhandled),
 * its answer is the text the CLI printed, and every tool call it made is answered. The turn path per mode (a CLI per
 * turn, a warm session) is `conformance.system.test.ts`.
 */

const CaptureRecord = Schema.Struct({ t: Schema.Number, dir: Schema.String, data: Schema.Json })
const decodeRecord = Schema.decodeUnknownSync(Schema.fromJsonString(CaptureRecord))
const TopLevelText = Schema.Struct({
  type: Schema.Literal('assistant'),
  parent_tool_use_id: Schema.optionalKey(Schema.Null),
  message: Schema.Struct({ content: Schema.Array(Schema.Json) }),
})
const TextBlock = Schema.Struct({ type: Schema.Literal('text'), text: Schema.String })
const LineType = Schema.Struct({ type: Schema.String, subtype: Schema.optionalKey(Schema.String) })

type Capture = { readonly name: string; readonly version: string; readonly stdout: ReadonlyArray<typeof Schema.Json.Type> }

const captures = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* path.fromFileUrl(new URL('./fixtures/claude-live/', import.meta.url))
  const names = (yield* fs.readDirectory(directory)).filter(name => name.endsWith('.ndjson')).sort()
  return yield* Effect.forEach(names, name =>
    Effect.map(fs.readFileString(path.join(directory, name)), (text): Capture => {
      const records = text
        .split('\n')
        .filter(line => line !== '')
        .map(line => decodeRecord(line))
      const version = Option.match(Schema.decodeUnknownOption(Schema.Struct({ claude: Schema.String }))(records[0]?.data), {
        onNone: () => 'unknown',
        onSome: note => note.claude,
      })
      return { name, version, stdout: records.flatMap(record => (record.dir === 'stdout' ? [record.data] : [])) }
    }),
  )
})

/** Each stdout line as the process reader sees it: its readable events, or why it was counted as unhandled. */
const read = (line: typeof Schema.Json.Type) => {
  const parsed = claudeCodeProtocol.parseLine(JSON.stringify(line))
  const kind = Option.match(Schema.decodeUnknownOption(LineType)(line), {
    onNone: () => 'not an object',
    onSome: each => [each.type, each.subtype].filter(Boolean).join('/'),
  })
  const none: ReadonlyArray<ExternalEvent> = []
  if (Option.isNone(parsed)) return { events: none, unhandled: kind }
  const { readable, unhandled } = readableEvents(parsed.value)
  return { events: readable, unhandled: unhandled ? kind : null }
}

const textsOf = (events: ReadonlyArray<ExternalEvent>) => events.flatMap(event => (event._tag === 'Text' ? [event.text] : []))

describe('every recorded claude session conforms to the claude-code protocol', () => {
  it.layer(NodeServices.layer)(it => {
    it.effect('no recorded line is unhandled: each one is read or known and ignored', () =>
      Effect.gen(function* () {
        for (const capture of yield* captures) {
          const unhandled = capture.stdout.flatMap(line => Option.fromNullishOr(read(line).unhandled).pipe(Option.toArray))
          assert.deepStrictEqual([...new Set(unhandled)], [], `${capture.name} (claude ${capture.version}) has lines the protocol cannot read`)
        }
      }),
    )

    it.effect("the answer posted is the text the CLI printed, its subagents' text kept apart", () =>
      Effect.gen(function* () {
        for (const capture of yield* captures) {
          const printed = capture.stdout.flatMap(line =>
            Option.match(Schema.decodeUnknownOption(TopLevelText)(line), {
              onNone: () => [],
              onSome: assistant =>
                assistant.message.content.flatMap(block =>
                  Option.match(Schema.decodeUnknownOption(TextBlock)(block), { onNone: () => [], onSome: text => [text.text] }),
                ),
            }),
          )
          const posted = capture.stdout.flatMap(line => textsOf(read(line).events))
          assert.deepStrictEqual(posted, printed, `${capture.name} (claude ${capture.version})`)
        }
      }),
    )

    it.effect('every tool call the CLI made is answered by a tool result or its background task, unless the capture stopped it', () =>
      Effect.gen(function* () {
        for (const capture of yield* captures) {
          const events = capture.stdout.flatMap(line => read(line).events)
          const calls = events.flatMap(event => (event._tag === 'ToolCall' ? [event.callId] : []))
          const answered = new Set(events.flatMap(event => (event._tag === 'ToolResult' ? [event.callId] : [])))
          // A capture that ends while a tool still runs (an interrupt scenario, a held permission) leaves that call open.
          const open = calls.filter(call => !answered.has(call))
          assert.isAtMost(open.length, 1, `${capture.name} (claude ${capture.version}) leaves calls unanswered: ${open.join(', ')}`)
        }
      }),
    )
  })
})

import { PluginControl } from '@notrecode/runtime-contracts/services'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect, Option, Schema } from 'effect'
import { helloForget, helloGreet, helloMeet, NotMet, operations } from './contracts.ts'

/** `plugins.installed.hello.config`: validated by `plugins.configure`, published as JSON Schema for forms. */
export const configSchema = Schema.Struct({
  /** The word before the name. Default "Hello". */
  greeting: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
})

/** The installation's settings when the plugin runs under the runtime; the defaults anywhere else (a bare kernel, a test). */
const settings = Effect.gen(function* () {
  const control = yield* Effect.serviceOption(PluginControl)
  const raw = Option.isSome(control) ? yield* control.value.settingsOf('hello') : undefined
  return yield* Schema.decodeUnknownEffect(configSchema)(raw ?? {})
})

export default definePlugin({
  id: 'hello',
  version: '1.0.0',
  operations,
  setup: Effect.gen(function* () {
    const config = yield* settings

    // Per-generation state lives in setup: a reload builds a fresh set, nothing leaks across generations.
    const met = new Set<string>()
    const list = () => ({ met: [...met].sort() })
    return [
      contribute(helloGreet).impl({
        name: 'hello',
        run: input => {
          const text = `${config.greeting ?? 'Hello'} ${input.name}`
          return Effect.succeed({ text: input.shout === true ? `${text.toUpperCase()}!` : text })
        },
      }),
      contribute(helloMeet).impl({
        name: 'hello',
        run: input =>
          Effect.sync(() => {
            met.add(input.name)
            return list()
          }),
      }),
      contribute(helloForget).impl({
        name: 'hello',
        run: input =>
          met.delete(input.name)
            ? Effect.succeed(list())
            : Effect.fail(
                new NotMet({
                  name: input.name,
                  hint: `You never met ${input.name}: run \`notre hello meet ${input.name}\` first, or \`notre hello greet\` to see who is there.`,
                }),
              ),
      }),
      // One declaration: agent tool, MCP tool, `notre hello …` command and web palette action.
      exposeTools({
        name: 'hello',
        entries: [
          { _tag: 'Tool', operation: 'hello.greet', cli: { positional: ['name'] }, render: { _tag: 'Text', lines: ['{text}'] } },
          { _tag: 'Tool', operation: 'hello.meet', cli: { positional: ['name'] }, render: { _tag: 'Text', lines: ['met: {met|join:, }'] } },
          {
            _tag: 'Tool',
            operation: 'hello.forget',
            destructive: true,
            cli: { positional: ['name'] },
            render: { _tag: 'Text', lines: ['met: {met|join:, |default:nobody}'] },
          },
        ],
      }),
    ]
  }),
})

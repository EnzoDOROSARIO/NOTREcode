import { ChatBridgeConfig, unconfiguredHint } from '@maocode/chat-bridge/config'
import { Host } from '@maocode/host'
import { definePlugin } from '@maocode/kernel'
import { Effect } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { PluginControl } from './plugin-control.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'
import { Secrets } from './secrets.ts'

/**
 * The chat bridge (`chatBridge.*`): mirror a maocode thread into a Discord thread, both ways, with no turn started from chat.
 * Off by default: when on, it holds a resident Gateway connection under the installation's bot token. The token is the
 * `secret:` reference in `chat-bridge.discordToken`, resolved here, server-side; neither package loads until enabled.
 */
export const chatBridgeBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'chat-bridge',
    description: 'Mirror a maocode thread into a Discord thread: its messages go there, replies there come back, and only the owner starts the agent.',
    enabledByDefault: false,
    config: ChatBridgeConfig,
    manifest: {
      tags: ['collaboration', 'integrations'],
      area: 'general',
      name: 'Chat bridge',
      requires: { plugins: ['threads'] },
      capabilities: {
        operations: ['chatBridge.*'],
        permissions: ['net', 'secrets'],
        access: { net: true, secrets: ['DISCORD_BOT_TOKEN'] },
      },
    },
    load: async config => {
      const [bridge, discord] = await Promise.all([loadPlugin('@maocode/chat-bridge'), loadPlugin('@maocode/chat-discord')])
      const { chatBridgePlugin, unconfiguredAdapter } = bridge
      const declared = chatBridgePlugin({
        adapter: unconfiguredAdapter({ problem: 'no Discord server and channel are set', hint: unconfiguredHint }),
      })
      return [
        definePlugin({
          id: declared.id,
          version: declared.version,
          operations: declared.operations ?? [],
          setup: Effect.gen(function* () {
            const guild = config.discordGuild
            const channel = config.discordChannel
            if (guild === undefined || channel === undefined) return yield* declared.setup
            const secrets = yield* Secrets
            const token = yield* secrets.resolve(config.discordToken ?? 'secret:DISCORD_BOT_TOKEN').pipe(Effect.option)
            if (token._tag === 'None')
              return yield* chatBridgePlugin({
                adapter: unconfiguredAdapter({
                  problem: `${config.discordToken ?? 'secret:DISCORD_BOT_TOKEN'} is not set`,
                  hint: 'Store the Discord bot token with `mao secrets set DISCORD_BOT_TOKEN`, then restart `mao serve`.',
                }),
              }).setup
            const host = yield* Host
            // One server per installation home: host and home name it in the bot's single-listener lock.
            const instance = { host: (yield* host.hostname) ?? 'unknown host', home: (yield* PluginControl).home, id: String(host.pid) }
            const adapter = yield* discord
              .discordAdapter({
                token: token.value,
                guildId: guild,
                channelId: channel,
                lockChannelId: config.lockChannel,
                instance,
                baseUrl: config.discordApi,
              })
              .pipe(Effect.provide(FetchHttpClient.layer))
            return yield* chatBridgePlugin({
              adapter,
              prompters: config.prompters ?? 'owner',
              promptChannels: config.promptChannels ?? 'all',
              catchUp: config.catchUp ?? 'offer',
              profile: config.profile,
            }).setup
          }),
        }),
      ]
    },
  })

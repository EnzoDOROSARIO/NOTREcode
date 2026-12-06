import { ChatBridgeConfig, unconfiguredHint } from '@maocode/chat-bridge/config'
import { Host } from '@maocode/host'
import { definePlugin } from '@maocode/kernel'
import { Effect } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { PluginControl } from './plugin-control.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'
import { Secrets } from './secrets.ts'

/**
 * The chat bridge (`chatBridge.*`): mirror a maocode thread into a Discord thread, both ways, with no turn started from chat.
 * Off by default: when on, it holds a resident Gateway connection under the installation's bot token, or with
 * `chat-bridge.transport: relay` dials out to the Cloudflare chat-bridge Worker instead. The tokens are the `secret:`
 * references in `chat-bridge.discordToken` and `chat-bridge.relayToken`, resolved here, server-side; neither package
 * loads until enabled.
 */
/** The relay transport when `chat-bridge.transport` is `relay`: its Worker address and resolved token, or what is missing. */
const relayOf = Effect.fn('chat-bridge relay resolve')(function* (config: ChatBridgeConfig) {
  if (config.transport !== 'relay') return { _tag: 'Gateway' } as const
  if (config.relayUrl === undefined)
    return {
      _tag: 'Unconfigured',
      problem: 'chat-bridge.transport is relay but no relay address is set',
      hint: 'Deploy the chat-bridge Worker (packages/chat-bridge-worker/README.md), then `mao config set chat-bridge.relayUrl https://<worker>.workers.dev` and restart `mao serve`.',
    } as const
  const reference = config.relayToken ?? 'secret:CHAT_BRIDGE_RELAY_TOKEN'
  const token = yield* (yield* Secrets).resolve(reference).pipe(Effect.option)
  if (token._tag === 'None')
    return {
      _tag: 'Unconfigured',
      problem: `${reference} is not set`,
      hint: 'Store the Worker’s RELAY_TOKEN with `mao secrets set CHAT_BRIDGE_RELAY_TOKEN`, then restart `mao serve`.',
    } as const
  return { _tag: 'Relay', transport: { url: config.relayUrl, token: token.value } } as const
})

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
        access: { net: true, secrets: ['DISCORD_BOT_TOKEN', 'CHAT_BRIDGE_RELAY_TOKEN'] },
      },
    },
    load: async config => {
      // The fetch client loads with the bridge: a static import put it in the boot closure of every command.
      const [bridge, discord, fetchClient] = await Promise.all([
        loadPlugin('@maocode/chat-bridge'),
        loadPlugin('@maocode/chat-discord'),
        import('effect/http/FetchHttpClient'),
      ])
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
            const relay = yield* relayOf(config)
            if (relay._tag === 'Unconfigured') return yield* chatBridgePlugin({ adapter: unconfiguredAdapter(relay) }).setup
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
                relay: relay._tag === 'Relay' ? relay.transport : undefined,
              })
              .pipe(Effect.provide(fetchClient.layer))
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

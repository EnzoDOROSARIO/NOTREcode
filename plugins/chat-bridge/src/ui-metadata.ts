import type { UiContribution } from '@notrecode/runtime-contracts/ui'

/** Settings › Chat bridge: the channels the bot listens in, each with its agent profile and mode, and Add channels. */
export const chatBridgeSettingsSection = {
  _tag: 'SettingsSection',
  plugin: 'chat-bridge',
  id: 'chat-bridge.channels',
  title: 'Chat bridge',
  group: 'plugins',
  keywords: 'discord bot channels server links profile mode chat bridge',
  source: { _tag: 'Island', module: '@notrecode/chat-bridge/ui/channels' },
} satisfies UiContribution

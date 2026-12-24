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

/** What the thread's bridge card says while it is folded into the thread's one line: messages to catch up on, else a pause. */
export const chatBridgeBand = {
  _tag: 'ThreadBand',
  plugin: 'chat-bridge',
  id: 'thread',
  title: 'Chat bridge',
  rank: 400,
  query: { operation: 'chatBridge.thread', input: { thread: '{threadId}' } },
  needs: [{ when: { field: 'offer.count' }, text: ['{offer.count|plural:chat message|chat messages} to catch up on'] }],
  counts: [{ when: { field: 'pause.pausedBy' }, text: ['chat answers paused'] }],
} satisfies UiContribution

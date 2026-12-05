import { Clock, Effect } from 'effect'
import type { ChannelMessage, DiscordRest } from './rest.ts'

/**
 * Discord lets any number of Gateway sessions identify with one bot token and sends every one of them the same events
 * (sharding splits guilds, it does not elect a listener), and no API lists a bot's live sessions. Two maocode servers on
 * one token therefore both answer every message. The guard is a lease in Discord itself, so it holds across machines:
 * one message the bot writes in the configured channel names the server that listens and until when; its holder renews
 * it, every other server waits in standby, and `takeover` rewrites it.
 */

/** Which maocode server this is: one server runs per installation home, so host and home name it across restarts. */
export interface BridgeInstance {
  readonly host: string
  readonly home: string
  /** This process: a restart on the same home reclaims its own lease at once. */
  readonly id: string
}

/** The server a lock message names, and the message itself. */
export interface LockHolder {
  readonly messageId: string
  readonly host: string
  readonly home: string
  readonly id: string
  readonly until: number
}

const lockPattern = /^🔒 maocode chat-bridge lock · held by (.+) \((.+)\) · instance (\S+) · until (\d+)$/mu

const lockText = (instance: BridgeInstance, until: number) =>
  [
    `🔒 maocode chat-bridge lock · held by ${instance.host} (${instance.home}) · instance ${instance.id} · until ${until}`,
    `Only this maocode server listens to this bot (lease renewed until <t:${Math.floor(until / 1_000)}:T>); another one waits in standby. A person moves it with \`mao chat-bridge takeover\` on the other server.`,
  ].join('\n')

/** A lock message the bot itself wrote; anyone else's text that looks like one is not a lock. */
const holderOf = (message: ChannelMessage, botId: string): LockHolder | undefined => {
  if (message.author.id !== botId) return undefined
  const match = lockPattern.exec(message.content)
  if (match === null) return undefined
  return { messageId: message.id, host: match[1] ?? '', home: match[2] ?? '', id: match[3] ?? '', until: Number(match[4]) }
}

const sameServer = (holder: LockHolder, instance: BridgeInstance) => holder.host === instance.host && holder.home === instance.home

/** Snowflakes grow with time: the smaller id is the older message, and the older lock wins a tie. */
const olderFirst = (left: LockHolder, right: LockHolder) =>
  left.messageId.length === right.messageId.length ? left.messageId.localeCompare(right.messageId) : left.messageId.length - right.messageId.length

/** Who a standby server names as the listener: host and home, never the lock's text. */
export const describeHolder = (holder: LockHolder) => `${holder.host} (${holder.home})`

export type GuardVerdict = { readonly _tag: 'Held'; readonly messageId: string } | { readonly _tag: 'Standby'; readonly holder: LockHolder }

export interface GuardOptions {
  readonly rest: DiscordRest
  readonly channelId: string
  readonly instance: BridgeInstance
  /** How long a lease lasts without a renewal: a crashed holder's lock is free after this. */
  readonly ttlMs: number
}

export const makeGuard = Effect.fn('chat-bridge guard make')(function* (options: GuardOptions) {
  const botId = yield* Effect.cached(Effect.map(options.rest.me, user => user.id))
  const locks = Effect.gen(function* () {
    const me = yield* botId
    const messages = yield* options.rest.recentMessages(options.channelId)
    return messages.flatMap(message => holderOf(message, me) ?? []).sort(olderFirst)
  })
  const write = (messageId: string) =>
    Effect.flatMap(Clock.currentTimeMillis, now =>
      options.rest.edit({ channelId: options.channelId, messageId, content: lockText(options.instance, now + options.ttlMs) }),
    )
  const liveForeign = (all: ReadonlyArray<LockHolder>, now: number) => all.filter(each => !sameServer(each, options.instance) && each.until > now)

  /**
   * Take the lease unless another server holds a live one; `force` (a person's takeover) rewrites that server's lock
   * to name this one, which the other server reads at its next renewal and stops listening.
   */
  const acquire = (force: boolean) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const all = yield* locks
      const foreign = liveForeign(all, now)
      const first = foreign[0]
      if (first !== undefined && !force) return { _tag: 'Standby', holder: first } satisfies GuardVerdict
      const target = (force ? first : undefined) ?? all.find(each => sameServer(each, options.instance)) ?? all[0]
      if (target !== undefined) {
        yield* write(target.messageId)
        return { _tag: 'Held', messageId: target.messageId } satisfies GuardVerdict
      }
      const posted = yield* options.rest.send({ channelId: options.channelId, content: lockText(options.instance, now + options.ttlMs) })
      // Two servers that started together both posted: the older lock wins, the other removes its own and waits.
      const rival = liveForeign(yield* locks, now).find(each => olderFirst(each, { ...each, messageId: posted.id }) < 0)
      if (rival === undefined) return { _tag: 'Held', messageId: posted.id } satisfies GuardVerdict
      yield* options.rest.remove({ channelId: options.channelId, messageId: posted.id }).pipe(Effect.ignore)
      return { _tag: 'Standby', holder: rival } satisfies GuardVerdict
    })

  /**
   * The holder's renewal: extend the lease while the lock still names this server. A lock a takeover rewrote is lost; a
   * lock that left the channel's recent messages (or was deleted) is posted again, so the next server still finds it.
   */
  const renew = (messageId: string) =>
    Effect.gen(function* () {
      const all = yield* locks
      const mine = all.find(each => each.messageId === messageId)
      if (mine !== undefined && !sameServer(mine, options.instance)) return { _tag: 'Standby', holder: mine } satisfies GuardVerdict
      if (mine === undefined) {
        yield* options.rest.remove({ channelId: options.channelId, messageId }).pipe(Effect.ignore)
        return yield* acquire(false)
      }
      yield* write(messageId)
      return { _tag: 'Held', messageId } satisfies GuardVerdict
    })

  /** A lock this server still holds, removed on a clean stop so the next server need not wait out the lease. */
  const release = (messageId: string) =>
    Effect.gen(function* () {
      const mine = (yield* locks).find(each => each.messageId === messageId)
      if (mine !== undefined && sameServer(mine, options.instance)) yield* options.rest.remove({ channelId: options.channelId, messageId })
    }).pipe(Effect.ignore)

  /** A person's takeover: the lease names this server now, whoever held it; the answer names who did. */
  const takeover = Effect.gen(function* () {
    const previous = liveForeign(yield* locks, yield* Clock.currentTimeMillis)[0]
    const verdict = yield* acquire(true)
    return { previous: previous === undefined ? null : describeHolder(previous), verdict }
  })

  return { acquire, renew, release, takeover }
})

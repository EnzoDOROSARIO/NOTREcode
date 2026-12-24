import { assert, describe, it } from '@effect/vitest'
import { vi } from 'vitest'
import type { LandingStatus } from '../src/contracts.ts'
import type { FleetEvent } from '../src/landing-fleet.ts'
import { Refusals } from '../src/landing-refusals.ts'

/**
 * The owner read twenty refused lines in Needs attention twice (2026-12-22: "i still see these need attention
 * \"refused\" landing queue stuff (it should be discard automatically whenever not relevant anymore)"). A refusal asks
 * for attention only while somebody could still act on it: a newer attempt of the same work answers it, its changes are
 * already on main, origin lost its branch, or nobody touched it for `refusedStaysFor`.
 */

const stamp = (text: string): string => text
const millis = (text: string): number => Date.parse(text.replace(' ', 'T'))
const now = millis('2026-12-22 21:00:00')

const event = (n: number, at: string, bookmark: string, state: LandingStatus, detail = ''): FleetEvent => ({
  n,
  at: stamp(at),
  bookmark,
  state,
  detail,
})

const thread = 'by=thread-5a6693d2'

/** The three attempts the owner named, retried by one thread, each queued minutes after the one before it refused. */
const seams = [
  event(100, '2026-12-22 12:29:01', 'l-comp-4c-seams-rest-3', 'queued', thread),
  event(101, '2026-12-22 12:31:52', 'l-comp-4c-seams-rest-3', 'running', 'batch of 4 on m1-perso (lane 1)'),
  event(102, '2026-12-22 12:53:10', 'l-comp-4c-seams-rest-3', 'refused', 'NOT_PUSHED gate=tests reds=tests'),
  event(103, '2026-12-22 12:59:09', 'l-comp-4c-seams-rest-4', 'queued', thread),
  event(104, '2026-12-22 13:03:12', 'l-comp-4c-seams-rest-4', 'refused', 'NOT_PUSHED gate=tests reds=tests'),
  event(105, '2026-12-22 13:09:41', 'l-comp-4c-seams-rest-5', 'queued', thread),
  event(106, '2026-12-22 13:14:55', 'l-comp-4c-seams-rest-5', 'refused', 'NOT_PUSHED gate=tests reds=tests'),
]

const attentionOf = (
  events: ReadonlyArray<FleetEvent>,
  input: { readonly landed?: ReadonlyArray<string>; readonly gone?: ReadonlyArray<string>; readonly staysFor?: number } = {},
) =>
  Refusals.refusalAttention({
    events,
    landed: new Set(input.landed ?? []),
    gone: new Set(input.gone ?? []),
    now,
    staysFor: input.staysFor ?? 86_400,
  })

describe('a refusal still asks for attention only while somebody could act on it', () => {
  it('three attempts of one work leave one row: the older two are replaced by the newest of the work', () => {
    const attention = attentionOf(seams)

    assert.deepStrictEqual(attention.get('l-comp-4c-seams-rest-3'), { needsAttention: false, reason: 'replaced by 105' })
    assert.deepStrictEqual(attention.get('l-comp-4c-seams-rest-4'), { needsAttention: false, reason: 'replaced by 105' })
    assert.deepStrictEqual(attention.get('l-comp-4c-seams-rest-5'), { needsAttention: true, reason: null })
    // At most one row per piece of work can ask: the newest attempt, and never the three of them.
    assert.strictEqual([...attention.values()].filter(row => row.needsAttention).length, 1)
  })

  it('three refusals under one stem leave one row, and a lone name ending in a number beside them is not swallowed', () => {
    // The owner's own screen: -3, -4 and -5 of one work all refused, and l-pr-80 refused next to them. The three are one
    // piece of work (one thread, each queued after the one before refused); l-pr-80 has no sibling, so nothing answers it.
    const events = [
      ...seams,
      event(900, '2026-12-22 08:00:00', 'l-pr-80', 'queued', 'by=thread-aaaa'),
      event(901, '2026-12-22 08:40:00', 'l-pr-80', 'refused', 'NOT_PUSHED gate=tests'),
    ]
    const attention = attentionOf(events)

    assert.deepStrictEqual(attention.get('l-comp-4c-seams-rest-3'), { needsAttention: false, reason: 'replaced by 105' })
    assert.deepStrictEqual(attention.get('l-comp-4c-seams-rest-4'), { needsAttention: false, reason: 'replaced by 105' })
    assert.deepStrictEqual(attention.get('l-comp-4c-seams-rest-5'), { needsAttention: true, reason: null })
    assert.deepStrictEqual(attention.get('l-pr-80'), { needsAttention: true, reason: null })
    assert.strictEqual([...attention.values()].filter(row => row.needsAttention).length, 2, 'one row for the three attempts, and the lone l-pr-80')
  })

  it('a newer attempt that itself refused still answers the older one, and a newer one that is running answers it too', () => {
    const events = [
      event(200, '2026-12-22 09:00:00', 'l-main-green-18', 'queued', thread),
      event(201, '2026-12-22 09:20:00', 'l-main-green-18', 'refused', 'NOT_PUSHED gate=tests'),
      event(202, '2026-12-22 10:00:00', 'l-main-green-19', 'queued', thread),
      event(203, '2026-12-22 10:30:00', 'l-main-green-19', 'running', 'batch of 1 on m1-perso (lane 1)'),
    ]
    const attention = attentionOf(events)

    assert.deepStrictEqual(attention.get('l-main-green-18'), { needsAttention: false, reason: 'replaced by 202' })
    assert.strictEqual(attention.has('l-main-green-19'), false)
  })

  it('two works whose names both end in a number are not attempts of each other: another owner, and no retry order', () => {
    const events = [
      // Two threads pushed two pull requests; neither line was queued after the other's refusal.
      event(300, '2026-12-22 08:00:00', 'l-pr-80', 'queued', 'by=thread-aaaa'),
      event(301, '2026-12-22 08:40:00', 'l-pr-80', 'refused', 'NOT_PUSHED gate=tests'),
      event(302, '2026-12-22 08:10:00', 'l-pr-81', 'queued', 'by=thread-bbbb'),
      event(303, '2026-12-22 09:00:00', 'l-pr-81', 'refused', 'NOT_PUSHED gate=tests'),
      // One thread, two branches queued side by side: -9 and -10 are two works, not one retried twice, because
      // -10 was queued before -9 refused and nobody retried anything.
      event(310, '2026-12-22 06:50:00', 'l-batch-9', 'queued', thread),
      event(311, '2026-12-22 06:55:00', 'l-batch-10', 'queued', thread),
      event(312, '2026-12-22 07:20:00', 'l-batch-9', 'refused', 'NOT_PUSHED gate=tests'),
      event(313, '2026-12-22 07:30:00', 'l-batch-10', 'refused', 'NOT_PUSHED gate=tests'),
    ]
    const attention = attentionOf(events)

    for (const bookmark of ['l-pr-80', 'l-pr-81', 'l-batch-9', 'l-batch-10'])
      assert.deepStrictEqual(attention.get(bookmark), { needsAttention: true, reason: null }, bookmark)
  })

  it('a refusal whose changes are already on main leaves, and one main holds under no commit stays', () => {
    const events = [
      event(400, '2026-12-22 08:00:00', 'l-old-thing', 'refused', 'NOT_PUSHED gate=lint'),
      event(401, '2026-12-22 08:00:00', 'l-open-thing', 'refused', 'NOT_PUSHED gate=lint'),
    ]
    const attention = attentionOf(events, { landed: ['l-old-thing'] })

    assert.deepStrictEqual(attention.get('l-old-thing'), { needsAttention: false, reason: 'on main' })
    assert.deepStrictEqual(attention.get('l-open-thing'), { needsAttention: true, reason: null })
  })

  it('a refusal whose branch origin no longer has leaves', () => {
    const events = [event(500, '2026-12-22 08:00:00', 'l-deleted-branch', 'refused', 'NOT_PUSHED gate=tests')]
    const attention = attentionOf(events, { gone: ['l-deleted-branch'] })

    assert.deepStrictEqual(attention.get('l-deleted-branch'), { needsAttention: false, reason: 'gone from origin' })
  })

  it('a refusal nobody touched for refusedStaysFor leaves, and 0 means it never expires', () => {
    const events = [
      event(600, '2026-12-21 08:00:00', 'l-quiet-thing', 'refused', 'NOT_PUSHED gate=tests'),
      event(601, '2026-12-22 20:00:00', 'l-fresh-thing', 'refused', 'NOT_PUSHED gate=tests'),
      // Refused 23 h ago, and the same thread queued it again since: a retry is a touch, so the clock restarted.
      event(602, '2026-12-21 09:00:00', 'l-retried-thing', 'refused', 'NOT_PUSHED gate=tests'),
      event(603, '2026-12-22 19:00:00', 'l-retried-thing', 'queued', thread),
      event(604, '2026-12-22 20:30:00', 'l-retried-thing', 'refused', 'NOT_PUSHED gate=tests'),
    ]
    const attention = attentionOf(events)

    assert.deepStrictEqual(attention.get('l-quiet-thing'), { needsAttention: false, reason: 'untouched for 24 h' })
    assert.deepStrictEqual(attention.get('l-fresh-thing'), { needsAttention: true, reason: null })
    assert.deepStrictEqual(attention.get('l-retried-thing'), { needsAttention: true, reason: null })
    assert.deepStrictEqual(attentionOf(events, { staysFor: 0 }).get('l-quiet-thing'), { needsAttention: true, reason: null })
  })

  it('the first rule that holds names the reason, so a row never says two things', () => {
    const events = [event(700, '2026-12-21 08:00:00', 'l-both-rest', 'refused', 'NOT_PUSHED gate=tests')]
    const quiet = (landed: ReadonlyArray<string>, gone: ReadonlyArray<string>) => attentionOf(events, { landed, gone }).get('l-both-rest')

    assert.deepStrictEqual(quiet(['l-both-rest'], ['l-both-rest']), { needsAttention: false, reason: 'on main' })
    assert.deepStrictEqual(quiet([], ['l-both-rest']), { needsAttention: false, reason: 'gone from origin' })
  })

  it('a line requeued after its refusal is not a refusal any more, and a machine failure is one', () => {
    const events = [
      event(800, '2026-12-22 08:00:00', 'l-again', 'refused', 'NOT_PUSHED gate=tests'),
      event(801, '2026-12-22 09:00:00', 'l-again', 'queued', thread),
      event(802, '2026-12-22 08:00:00', 'l-refused', 'refused', 'NOT_PUSHED gate=tests'),
      event(803, '2026-12-22 08:00:00', 'l-landed', 'pushed', '(git batch of 1) 002fb6d'),
      event(804, '2026-12-22 08:00:00', 'l-machine', 'host-failed', 'ssh exit 255'),
    ]

    assert.deepStrictEqual(Refusals.refusalBookmarks(events).toSorted(), ['l-machine', 'l-refused'])
  })
})

describe('the rule on a ledger that keeps growing', () => {
  /** `count` refused lines of `count` different works, one after the other. */
  const refused = (count: number): ReadonlyArray<FleetEvent> =>
    Array.from({ length: count }, (_, index) => event(index, '2026-12-22 08:00:00', `l-work${String(index)}x-1`, 'refused', 'NOT_PUSHED gate=tests'))

  /** How many names the rule took apart: the real `exec` runs, only its calls are counted. */
  const namesRead = (events: ReadonlyArray<FleetEvent>): number => {
    const exec = vi.spyOn(RegExp.prototype, 'exec')
    try {
      assert.strictEqual(attentionOf(events).size, events.length)

      return exec.mock.calls.length
    } finally {
      exec.mockRestore()
    }
  }

  it('a refusal is held against its own work only: four times the lines cost four times the reads, not sixteen', () => {
    // 2026-12-24: 288 refusals against 2,298 lines took 316 ms at every read of the queue, on the server's one thread.
    assert.isAtMost(namesRead(refused(200)), 4 * namesRead(refused(50)))
  })
})

describe('the words the rules use', () => {
  it('a bookmark without its trailing number is the work it belongs to', () => {
    assert.strictEqual(Refusals.stemOf('l-comp-4c-seams-rest-5'), 'l-comp-4c-seams-rest')
    assert.strictEqual(Refusals.stemOf('l-pr-80'), 'l-pr')
    assert.strictEqual(Refusals.stemOf('l-plans-audit-108d'), 'l-plans-audit-108d')
  })

  it('the setting reads in hours, minutes or seconds, and the reason carries it whole', () => {
    assert.strictEqual(Refusals.staysText(86_400), '24 h')
    assert.strictEqual(Refusals.staysText(3_600), '1 h')
    assert.strictEqual(Refusals.staysText(5_400), '90 min')
    assert.strictEqual(Refusals.staysText(45), '45 s')
  })
})

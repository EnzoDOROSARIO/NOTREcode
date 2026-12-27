// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { LayoutMessage } from '@notrecode/docklayout'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { viewer } from '@notrecode/web-plugin/viewer'
import { Effect, Option } from 'effect'
import { decodePhoneBar, PhonePlaces, resolvePhonePlaces, type PhoneBar } from '../src/web/shell/phone-places.ts'
import { ShellMessage } from '../src/web/shell/shell-model.ts'
import { appeared } from './fixtures/appeared.ts'
import { bootShell, shellRegistry, untilDrawn } from './fixtures/shell-root.ts'

const everyone = () => true
const bar = (places: ReadonlyArray<string>, extra: Partial<PhoneBar> = {}): PhoneBar => ({ places: [...places], ...extra })

describe('the phone bar’s resolved places', () => {
  it('keeps today’s bar when unset: Threads, Inbox, the New corner button, Search and More', () => {
    const places = resolvePhonePlaces(undefined, { known: everyone, guest: false })
    assert.deepStrictEqual(
      places.map(place => place.id),
      ['phone-nav-threads', 'phone-nav-inbox', 'phone-nav-new', 'phone-nav-search', 'open-sidebar'],
    )
    assert.deepStrictEqual(
      places.map(place => place.type),
      ['panel', 'inbox', 'new', 'search', 'more'],
    )
    assert.deepStrictEqual(
      places.find(place => place.type === 'inbox'),
      {
        place: 'inbox',
        type: 'inbox',
        panel: 'notification-inbox',
        id: 'phone-nav-inbox',
        badge: 'notification-inbox',
        current: [],
        fab: false,
      },
    )
    assert.isTrue(places.find(place => place.type === 'new')?.fab, 'New is the corner button while the setting is unset')
  })

  it('leaves out a panel kind nobody registered', () => {
    const places = resolvePhonePlaces(bar(['threads', 'ghost', 'search']), { known: kind => kind !== 'ghost', guest: false })
    assert.deepStrictEqual(
      places.map(place => place.place),
      ['threads', 'search'],
    )
  })

  it('leaves Inbox and New out for a guest', () => {
    const places = resolvePhonePlaces(bar(['threads', 'inbox', 'new', 'projects', 'search']), { known: everyone, guest: true })
    assert.deepStrictEqual(
      places.map(place => place.place),
      ['threads', 'projects', 'search'],
    )
    const fallback = resolvePhonePlaces(undefined, { known: everyone, guest: true })
    assert.deepStrictEqual(
      fallback.map(place => place.place),
      ['threads', 'search', 'more'],
    )
  })

  it('falls back to today’s bar when fewer than two places are left', () => {
    const unknown = resolvePhonePlaces(bar(['threads', 'ghost']), { known: kind => kind !== 'ghost', guest: false })
    assert.deepStrictEqual(
      unknown.map(place => place.place),
      ['threads', 'inbox', 'new', 'search', 'more'],
    )
    const duplicate = resolvePhonePlaces(bar(['threads', 'threads']), { known: everyone, guest: false })
    assert.deepStrictEqual(
      duplicate.map(place => place.place),
      ['threads', 'inbox', 'new', 'search', 'more'],
    )
  })

  it('treats inbox as the notifications kind and keeps the first of duplicates', () => {
    const aliased = resolvePhonePlaces(bar(['inbox', 'notification-inbox', 'search']), { known: everyone, guest: false })
    assert.deepStrictEqual(
      aliased.map(place => place.place),
      ['inbox', 'search'],
    )
    assert.strictEqual(aliased[0]?.panel, 'notification-inbox')
    const direct = resolvePhonePlaces(bar(['notification-inbox', 'inbox', 'search']), { known: everyone, guest: false })
    assert.deepStrictEqual(
      direct.map(place => place.place),
      ['notification-inbox', 'search'],
    )
    assert.strictEqual(direct[0]?.id, 'phone-nav-notification-inbox')
  })

  it('marks a place current through the kinds its current entry lists', () => {
    const places = resolvePhonePlaces(bar(['threads', 'search'], { current: { threads: ['thread'] } }), { known: everyone, guest: false })
    assert.deepStrictEqual(places.find(place => place.place === 'threads')?.current, ['thread'])
    assert.deepStrictEqual(places.find(place => place.place === 'search')?.current, [])
  })

  it('shows the badge its badges entry names, else its own kind’s', () => {
    const places = resolvePhonePlaces(bar(['threads', 'inbox'], { badges: { threads: 'notification-inbox', inbox: 'threads' } }), {
      known: everyone,
      guest: false,
    })
    assert.strictEqual(places.find(place => place.place === 'threads')?.badge, 'notification-inbox')
    assert.strictEqual(places.find(place => place.place === 'inbox')?.badge, 'threads')
  })

  it('keys a declared badge apart from a kind id and reads only declared ones', () => {
    const declared = { operation: 'threads.counts', field: 'needsYou', watch: 'threads.countsWatch' } as const
    const configured = bar(['threads', 'inbox'], { badges: { threads: declared, inbox: 'threads' } })
    const places = resolvePhonePlaces(configured, { known: everyone, guest: false })

    assert.strictEqual(places.find(place => place.place === 'threads')?.badge, 'phone:threads')
    assert.strictEqual(places.find(place => place.place === 'inbox')?.badge, 'threads')
    assert.deepStrictEqual(PhonePlaces.badgeSources(configured, places), [{ kind: 'phone:threads', badge: declared }])
    assert.deepStrictEqual(PhonePlaces.badgeSources(undefined, resolvePhonePlaces(undefined, { known: everyone, guest: false })), [])
    const kindsOnly = bar(['threads'], { badges: { threads: 'notification-inbox' } })
    assert.deepStrictEqual(PhonePlaces.badgeSources(kindsOnly, resolvePhonePlaces(kindsOnly, { known: everyone, guest: false })), [])
  })

  it('carries a declared badge tone and a per-place icon on the resolved place', () => {
    const declared = { operation: 'threads.counts', field: 'needsYou', watch: 'threads.countsWatch', tone: 'attention' } as const
    const configured = bar(['threads', 'new', 'projects', 'search'], {
      badges: { threads: declared },
      icons: { new: 'plus', projects: 'grid' },
    })
    const places = resolvePhonePlaces(configured, { known: everyone, guest: false })

    assert.strictEqual(places.find(place => place.place === 'threads')?.tone, 'attention')
    assert.strictEqual(places.find(place => place.place === 'new')?.icon, 'plus')
    assert.strictEqual(places.find(place => place.place === 'projects')?.icon, 'grid')
    assert.isUndefined(places.find(place => place.place === 'search')?.icon)
    // The count reader is still handed a plain PanelBadge whose own tone stays in the three it knows.
    assert.deepStrictEqual(PhonePlaces.badgeSources(configured, places), [
      { kind: 'phone:threads', badge: { operation: 'threads.counts', field: 'needsYou', watch: 'threads.countsWatch' } },
    ])
  })

  it('decodes the zen bar and refuses a malformed value as unset', () => {
    const declared = { operation: 'threads.counts', field: 'needsYou', watch: 'threads.countsWatch' }
    const decoded = decodePhoneBar({
      places: ['threads', 'new', 'projects', 'search'],
      badges: { threads: declared },
      current: { threads: ['thread'] },
      hides: 'scroll',
    })
    assert.isTrue(Option.isSome(decoded))
    assert.deepStrictEqual(Option.getOrThrow(decoded).badges, { threads: declared })
    assert.isTrue(Option.isNone(decodePhoneBar({ places: ['threads'] })))
    assert.isTrue(Option.isNone(decodePhoneBar({ places: ['threads', 'search'], badges: { threads: { field: 'needsYou' } } })))
    assert.isTrue(Option.isNone(decodePhoneBar(undefined)))

    const styled = {
      places: ['threads', 'new', 'projects', 'search'],
      badges: { threads: { ...declared, tone: 'attention' } },
      icons: { new: 'plus', projects: 'grid' },
      current: { threads: ['thread'] },
      hides: 'scroll',
    } as const
    assert.deepStrictEqual(Option.getOrThrow(decodePhoneBar(styled)), styled)
    assert.isTrue(Option.isNone(decodePhoneBar({ places: ['threads', 'search'], badges: { threads: { ...declared, tone: 'loud' } } })))
    assert.isTrue(Option.isNone(decodePhoneBar({ places: ['threads', 'search'], icons: { new: 1 } })))
  })
})

const bootConfigured = (phoneBar: PhoneBar, participant = 'local') =>
  Effect.gen(function* () {
    const previous = viewer.participant
    yield* Effect.addFinalizer(() => Effect.sync(() => (viewer.participant = previous)))
    viewer.participant = Option.fromUndefinedOr(participant)
    const registry = shellRegistry()
    registry.registerKind({ id: 'notification-inbox', title: 'Notifications', plugin: 'inbox', multiple: false, body: () => new Promise(() => undefined) })
    registry.registerKind({ id: 'projects', title: 'Projects', plugin: 'projects', multiple: false, body: () => new Promise(() => undefined) })
    const page = yield* bootShell({ registry })
    page.root.send(ShellMessage.GotPanelsMessage({ message: LayoutMessage.ChangedViewport({ phone: true }) }))
    page.root.send(ShellMessage.ReceivedPhoneBar({ phoneBar: Option.some(phoneBar), search: 'palette' }))
    yield* appeared(page.element, '#phone-nav')

    return page
  })

const itemIds = (element: Element) => [...element.querySelectorAll('#phone-nav [data-phone-nav-item]')].map(node => node.getAttribute('data-phone-nav-item'))

describe('the phone bar drawn from web.phoneBar', () => {
  it.effect('draws the configured places in order, with New as a bar item and the scroll hide mode', () =>
    Effect.gen(function* () {
      const page = yield* bootConfigured({
        places: ['threads', 'new', 'projects', 'search'],
        badges: { threads: { operation: 'threads.counts', field: 'needsYou', watch: 'threads.countsWatch' } },
        current: { threads: ['thread'] },
        hides: 'scroll',
      })
      yield* untilDrawn(page.element, () => itemIds(page.element).length === 4)
      assert.deepStrictEqual(itemIds(page.element), ['phone-nav-threads', 'phone-nav-new', 'phone-nav-projects', 'phone-nav-search'])
      assert.lengthOf(page.element.querySelectorAll('#phone-nav-new'), 1, 'New is the bar item, not a second corner button')
      assert.strictEqual(page.element.querySelector('#phone-nav')?.getAttribute('data-phone-bar-hides'), 'scroll')
      assert.include(page.element.querySelector('#phone-nav-projects')?.textContent ?? '', 'Projects')
    }).pipe(Effect.scoped),
  )

  it.effect('draws a declared badge’s count under its phone:<place> key', () =>
    Effect.gen(function* () {
      const page = yield* bootConfigured({
        places: ['threads', 'new', 'projects', 'search'],
        badges: { threads: { operation: 'threads.counts', field: 'needsYou', watch: 'threads.countsWatch' } },
      })
      yield* untilDrawn(page.element, () => itemIds(page.element).length === 4)
      page.root.send(ShellMessage.ReceivedBadge({ kind: 'phone:threads', count: 3, tone: 'accent' }))
      yield* untilDrawn(page.element, () => page.element.querySelector('#phone-nav-threads')?.getAttribute('aria-label') === 'Threads, 3 waiting')
      assert.strictEqual(page.element.querySelector('#phone-nav-threads [data-tone]')?.textContent, '3')
      assert.strictEqual(page.element.querySelector('#phone-nav-threads [data-tone]')?.getAttribute('data-tone'), 'accent', 'today’s tone stays')
    }).pipe(Effect.scoped),
  )

  it.effect('draws a declared attention tone on the bar badge and the configured icon for New and Projects', () =>
    Effect.gen(function* () {
      const page = yield* bootConfigured({
        places: ['threads', 'new', 'projects', 'search'],
        badges: { threads: { operation: 'threads.counts', field: 'needsYou', watch: 'threads.countsWatch', tone: 'attention' } },
        icons: { new: 'plus', projects: 'grid' },
      })
      yield* untilDrawn(page.element, () => itemIds(page.element).length === 4)
      page.root.send(ShellMessage.ReceivedBadge({ kind: 'phone:threads', count: 3, tone: 'accent' }))
      yield* untilDrawn(page.element, () => page.element.querySelector('#phone-nav-threads')?.getAttribute('aria-label') === 'Threads, 3 waiting')
      assert.strictEqual(page.element.querySelector('#phone-nav-threads [data-tone]')?.getAttribute('data-tone'), 'attention')
      const drawsMask = (selector: string, mask: string) =>
        [...page.element.querySelectorAll(`${selector} *`)].some(node => mask.split(/\s+/u).every(name => node.classList.contains(name)))
      assert.isTrue(drawsMask('#phone-nav-new', iconMasks.plus), 'New draws a plus')
      assert.isTrue(drawsMask('#phone-nav-projects', iconMasks.grid), 'Projects draws a 2 by 2 grid')
    }).pipe(Effect.scoped),
  )

  it.effect('leaves Inbox and New out for a guest, with no corner button either', () =>
    Effect.gen(function* () {
      const page = yield* bootConfigured({ places: ['threads', 'inbox', 'new', 'projects', 'search'] }, 'guest:inv_1:1')
      yield* untilDrawn(page.element, () => itemIds(page.element).length === 3)
      assert.deepStrictEqual(itemIds(page.element), ['phone-nav-threads', 'phone-nav-projects', 'phone-nav-search'])
      assert.isNull(page.element.querySelector('#phone-nav-new'))
      assert.isNull(page.element.querySelector('#phone-nav-inbox'))
    }).pipe(Effect.scoped),
  )

  it.effect('folds after a real scroll either way, again after each return, and comes back by its handle, a swipe to the right, the end and another view', () =>
    Effect.gen(function* () {
      const page = yield* bootConfigured({ places: ['threads', 'new', 'projects', 'search'], hides: 'scroll' })
      const nav = yield* appeared(page.element, '#phone-nav')
      const thread = yield* appeared(page.element, '#thread-view')
      const list = document.createElement('div')
      list.setAttribute('data-part', 'thread-scroll')
      thread.append(list)
      // The thread counts its offset from its end: 0 at the newest message, negative above it.
      let top = 0
      Object.defineProperty(list, 'scrollTop', { get: () => top })
      const scrollBy = (by: number) => {
        top += by
        list.dispatchEvent(new Event('scroll'))
      }
      const drag = (by: number) => {
        list.dispatchEvent(new WheelEvent('wheel', { deltaY: by, bubbles: true }))
        scrollBy(by)
      }
      const folded = () => nav.hasAttribute('data-hidden')
      yield* untilDrawn(page.element, () => itemIds(page.element).length === 4)
      scrollBy(0)
      drag(-100)
      assert.isFalse(folded(), 'a nudge keeps it')
      drag(20)
      assert.isFalse(folded(), 'so does turning back')
      drag(-100)
      assert.isTrue(folded(), 'a real scroll up folds it, small turns back included')
      scrollBy(-100)
      scrollBy(60)
      assert.isTrue(folded(), 'the thread moving its own offset is no scroll of the reader’s')
      drag(-600)
      drag(60)
      assert.isTrue(folded(), 'scrolling down keeps it folded')

      const press = () => nav.querySelector<HTMLElement>('[data-phone-bar-show]')?.click()
      press()
      assert.isFalse(folded(), 'one press of the handle brings it back')
      drag(100)
      assert.isFalse(folded(), 'a nudge down keeps it')
      drag(100)
      assert.isTrue(folded(), 'after a press, a real scroll down folds it again')
      press()
      drag(-200)
      assert.isTrue(folded(), 'and so does one up')
      scrollBy(-200 - top)
      press()
      drag(180)
      assert.isFalse(folded(), 'close to the end, where it returns anyway, it stays')

      const touch = (type: string, clientX: number, clientY: number, from: Element = list) => {
        const event = new Event(type, { bubbles: true })
        Object.defineProperty(event, 'touches', { value: [{ clientX, clientY }] })
        from.dispatchEvent(event)
      }
      drag(-200)
      touch('touchstart', 100, 300)
      touch('touchmove', 130, 302)
      assert.isTrue(folded(), 'a short move to the right keeps it folded')
      touch('touchmove', 170, 360)
      assert.isTrue(folded(), 'a slanted move is a scroll')
      touch('touchmove', 200, 310)
      assert.isFalse(folded(), 'a swipe to the right brings it back')

      const code = document.createElement('pre')
      Object.defineProperty(code, 'scrollLeft', { value: 80 })
      list.append(code)
      drag(-200)
      touch('touchstart', 100, 300, code)
      touch('touchmove', 220, 300, code)
      assert.isTrue(folded(), 'a scrolled code block keeps the swipe for itself')
      scrollBy(-top)
      assert.isFalse(folded(), 'the end of the thread brings it back')

      drag(-200)
      assert.isTrue(folded())
      page.element.querySelector<HTMLElement>('#phone-nav-projects')?.click()
      yield* untilDrawn(page.element, () => !folded())
    }).pipe(Effect.scoped),
  )
})

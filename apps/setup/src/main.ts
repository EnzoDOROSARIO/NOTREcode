import 'yumcss:css'
import './base.css'
import { decodeProjection, type DiscoverEntry } from '@maocode/discover-ui/catalog'
import { Effect, Exit, Layer } from 'effect'
import { FetchHttpClient, type HttpClient } from 'effect/http'
import type { SecretInput, SetupBridgeFailure, SetupFailure } from '@maocode/discover-ui/adapters'
import { SetupBridge } from './bridge-client.ts'
import { Paint } from './paint.ts'
import { SetupFlow, type WizardAction, type WizardData, type WizardState } from './wizard.ts'

/**
 * The page's entry: trade the URL fragment for a session, read the catalog the build wrote beside the bundle, and wire
 * the reducer to the DOM. Everything that changes this installation goes through /api/setup/, with the CSRF token this
 * module keeps in memory — the same routes mao setup --web exposes, so the page and the CLI change the same thing.
 */

const host = document.querySelector('#setup')
let csrfToken: string | null = null
let state: WizardState = SetupFlow.initialState()
let data: WizardData = { entries: [], catalog: { plugins: [], presets: [] }, snapshot: null, catalogMissing: true }

const draw = () => {
  if (host instanceof HTMLElement) Paint.mount(document, host, SetupFlow.render(state, data))
}

/**
 * Which review launch is current: bumped whenever the selection or the step a plan was asked for changes, so an answer
 * that comes back after that is dropped instead of becoming a plan nobody reviewed.
 */
let reviewTicket = 0

/** The actions that make a preview ask-again: a switch change, a step back, or a review that is starting. */
const invalidatesPreview = (action: WizardAction): boolean =>
  action._tag === 'ReviewStarted' ||
  action._tag === 'Back' ||
  action._tag === 'Seed' ||
  action._tag === 'Toggle' ||
  action._tag === 'AllOn' ||
  action._tag === 'Defaults'

const dispatch = (action: WizardAction) => {
  if (invalidatesPreview(action)) reviewTicket += 1
  state = SetupFlow.reduce(state, action)
  draw()
}

/**
 * The page's one transport: the browser's own fetch, sending this origin's cookie on every route, because the bridge's
 * session cookie is http-only and only the browser can attach it. Provided here, once, rather than by each caller.
 */
const pageHttp = Layer.merge(FetchHttpClient.layer, Layer.succeed(FetchHttpClient.RequestInit, { credentials: 'same-origin' }))

/** The bridge lives beside the page that reads it: every route resolves against the address this page was served from. */
const bridgeBase = (): URL => new URL('/api/setup/', globalThis.location.href)

type Outcome<A> = { readonly ok: true; readonly value: A } | { readonly ok: false; readonly failure: SetupFailure }

const run = async <A>(effect: Effect.Effect<A, SetupBridgeFailure, HttpClient.HttpClient>): Promise<Outcome<A>> => {
  const exit = await Effect.runPromiseExit(effect.pipe(Effect.provide(pageHttp)))
  if (Exit.isSuccess(exit)) return { ok: true, value: exit.value }
  // A defect carries no advice: failureOf answers the reload a person can act on instead of squashing a stack.
  return { ok: false, failure: SetupBridge.failureOf(exit.cause) }
}

/** The catalog this build carries, or a page that says which command writes it. */
const loadCatalog = async (): Promise<{ readonly entries: ReadonlyArray<DiscoverEntry>; readonly missing: boolean }> => {
  const response = await fetch('catalog.json', { credentials: 'same-origin' })
  if (!response.ok) return { entries: [], missing: true }
  const decoded = decodeProjection(await response.json())
  if ('refusal' in decoded) {
    dispatch({ _tag: 'Failed', failure: decoded.refusal })
    return { entries: [], missing: true }
  }
  return { entries: decoded.projection.entries, missing: false }
}

/**
 * Review the change the current switches make: one plan, shown before anything is written. The launch takes a ticket and
 * the step it started from; an answer that returns after either moved describes a review the reader has left behind, so
 * it is dropped rather than offered to Apply.
 */
const review = async () => {
  const client = clientOf()
  if (client === null) return
  dispatch({ _tag: 'ReviewStarted' })
  const launch = { ticket: reviewTicket, step: state.step }
  const outcome = await run(client.review({ target: 'installation', document: SetupFlow.documentFor(data.catalog, state.switches, new Date().toISOString()) }))
  if (launch.ticket !== reviewTicket || launch.step !== state.step) return
  if (outcome.ok) dispatch({ _tag: 'Reviewed', preview: outcome.value })
  else dispatch({ _tag: 'Failed', failure: outcome.failure })
}

/**
 * Leave the key step: the reducer decides whether the logins step comes next, and only a state with nothing left to
 * adopt goes straight to the review that reads the switches.
 */
const advanceFromKey = async () => {
  dispatch({ _tag: 'SkipKey' })
  if (state.step === 'review') await review()
}

/** Apply the plan that was reviewed; a drifted configuration sends the reader back to a fresh review, not into a write. */
const apply = async () => {
  const client = clientOf()
  const preview = state.preview
  if (client === null || preview === null) return
  const outcome = await run(client.apply(preview.planId))
  if (outcome.ok) {
    dispatch({ _tag: 'Applied', applied: outcome.value })
    return
  }
  dispatch({ _tag: 'Failed', failure: outcome.failure })
  await review()
}

/**
 * Store the pasted key: the input is cleared before the call returns, so the value never sits in the document. The alias
 * is required because the store names a key by it: `secrets.set` refuses a value with neither alias nor provider, and
 * the bridge's own answer would then be a refusal after the value already travelled.
 */
const saveSecret = async () => {
  const client = clientOf()
  const value = document.querySelector('[data-field="secret-value"]')
  const alias = document.querySelector('[data-field="secret-alias"]')
  if (client === null || !(value instanceof HTMLInputElement)) return
  const pasted = value.value
  value.value = ''
  if (pasted === '') {
    dispatch({ _tag: 'Failed', failure: { message: 'no key to store', hint: 'Paste the key again, or skip this step.' } })
    return
  }
  const named = alias instanceof HTMLInputElement ? alias.value.trim() : ''
  if (named === '') {
    dispatch({
      _tag: 'Failed',
      failure: { message: 'the key needs an alias', hint: 'Name the key (for example anthropic), so config values can refer to it. Paste the key again.' },
    })
    return
  }
  const secret: SecretInput = { value: pasted, alias: named, replace: true }
  const outcome = await run(client.saveSecret(secret))
  if (!outcome.ok) return dispatch({ _tag: 'Failed', failure: outcome.failure })
  dispatch({ _tag: 'SecretSaved', stored: outcome.value })
  if (state.step === 'review') await review()
}

const finish = async () => {
  const client = clientOf()
  if (client === null) return
  const outcome = await run(client.finish())
  if (!outcome.ok) dispatch({ _tag: 'Failed', failure: outcome.failure })
  else if (host instanceof HTMLElement) host.replaceChildren(document.createTextNode('setup finished: the bridge stopped, and this tab can close.'))
}

const clientOf = () => (csrfToken === null ? null : SetupBridge.client({ base: bridgeBase(), csrf: csrfToken }))
const loginsOf = () => (csrfToken === null ? null : SetupBridge.logins({ base: bridgeBase(), csrf: csrfToken }))

/** The CLI logins this machine has, re-read after an adoption so the rows say what the installation now is. */
const loadLogins = async () => {
  const client = loginsOf()
  if (client === null) return
  const outcome = await run(client.read())
  if (outcome.ok) dispatch({ _tag: 'Detected', logins: outcome.value })
  else dispatch({ _tag: 'Failed', failure: outcome.failure })
}

/** Adopt one detected login: nothing is written until this runs from a click on that row. */
const adopt = async (id: string) => {
  const client = loginsOf()
  if (client === null) return
  const outcome = await run(client.adopt(id))
  if (!outcome.ok) return dispatch({ _tag: 'Failed', failure: outcome.failure })
  // The rows are what the bridge reports now, not what the page hoped: the adopted one names its account.
  await loadLogins()
}

const perform = async (action: string, element: Element) => {
  if (action === 'start') return dispatch({ _tag: 'Start' })
  if (action === 'toggle') {
    const id = element.getAttribute('data-plugin')
    if (id !== null) dispatch({ _tag: 'Toggle', id, enabled: element.getAttribute('data-enabled') === 'true' })
    return
  }
  if (action === 'all-on') return dispatch({ _tag: 'AllOn', entries: data.entries })
  if (action === 'defaults') return dispatch({ _tag: 'Defaults' })
  if (action === 'to-key') return dispatch({ _tag: 'AskKey' })
  if (action === 'skip-key') return advanceFromKey()
  if (action === 'adopt') {
    const id = element.getAttribute('data-login')
    if (id !== null) await adopt(id)
    return
  }
  if (action === 'review') await review()
  if (action === 'save-secret') await saveSecret()
  if (action === 'apply') await apply()
  if (action === 'back') return dispatch({ _tag: 'Back' })
  if (action === 'finish') await finish()
}

/** One listener for every action: the view tree carries data-action, never an inline handler (the bridge's CSP). */
const listen = () => {
  if (!(host instanceof HTMLElement)) return
  host.addEventListener('click', event => {
    const target = event.target
    if (!(target instanceof Element)) return
    const action = target.closest('[data-action]')?.getAttribute('data-action')
    if (action === null || action === undefined) return
    const element = target.closest('[data-action]')
    if (element === null) return
    void perform(action, element)
  })
  // The picker re-renders whole steps, so a filter keystroke would lose the caret: put it back where it was.
  host.addEventListener('input', event => {
    const input = event.target
    if (!(input instanceof HTMLInputElement) || input.getAttribute('data-field') !== 'plugin-filter') return
    dispatch({ _tag: 'Filter', query: input.value })
    const next = document.querySelector('[data-field="plugin-filter"]')
    if (next instanceof HTMLInputElement) {
      next.focus()
      next.setSelectionRange(next.value.length, next.value.length)
    }
  })
  window.addEventListener('hashchange', () => {
    const match = /^#plugin-(.+)$/u.exec(location.hash)
    dispatch({ _tag: 'Select', id: match?.[1] ?? null })
  })
}

const boot = async () => {
  if (!(host instanceof HTMLElement)) return
  listen()
  draw()
  const bootstrap = location.hash.replace(/^#/u, '')
  if (bootstrap !== '') history.replaceState(null, '', location.pathname)
  const catalog = await loadCatalog()
  const session = bootstrap === '' ? null : await run(SetupBridge.exchange({ base: bridgeBase(), bootstrap }))
  if (session !== null && !session.ok) {
    dispatch({ _tag: 'Failed', failure: session.failure })
    return
  }
  if (session !== null && session.ok) csrfToken = session.value.csrf
  const client = clientOf()
  const snapshot = client === null ? null : await run(client.state())
  data = {
    entries: catalog.entries,
    catalog: SetupFlow.catalogOf(catalog.entries),
    snapshot: snapshot !== null && snapshot.ok ? snapshot.value : null,
    catalogMissing: catalog.missing,
  }
  if (snapshot !== null && !snapshot.ok) dispatch({ _tag: 'Failed', failure: snapshot.failure })
  // The logins this machine already has: read before the picker opens, so the flow knows whether that step is one.
  await loadLogins()
  // Resume from the installation as it is: the switches it already sets are where the picker opens.
  dispatch({ _tag: 'Seed', switches: SetupFlow.seedSwitches({ entries: data.entries, snapshot: data.snapshot }) })
  draw()
}

void boot()

import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'
import { BrowserConsoleEntry, BrowserNetworkEntry, BrowserNode } from './protocol.ts'

/**
 * A worker browser that is not there, or that refused: every refusal names the next step, never a dead end. A browser is
 * a process this machine chooses to run, so "unavailable" is a normal answer (off, no capable worker, wrong profile).
 */
export class BrowserRefused extends Schema.TaggedError<BrowserRefused>()('BrowserRefused', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The refusal every operation answers while the plugin is off: the panel draws it as its off state, not as a failure. */
export const browserOffMessage = 'the thread browser is off'

const BrowserThread = Schema.Struct({ threadId: Schema.NonEmptyString })
const BrowserNavigateInput = Schema.Struct({ threadId: Schema.NonEmptyString, url: Schema.NonEmptyString })
const BrowserReferenceInput = Schema.Struct({ threadId: Schema.NonEmptyString, ref: Schema.NonEmptyString })
const BrowserFillInput = Schema.Struct({ threadId: Schema.NonEmptyString, ref: Schema.NonEmptyString, value: Schema.String })

/** A ref names one element of exactly one snapshot: a later snapshot mints new refs and the old ones go stale. */
const BrowserSnapshot = Schema.Struct({
  generation: Schema.Int,
  url: Schema.String,
  title: Schema.String,
  nodes: Schema.Array(BrowserNode),
})
const BrowserDone = Schema.Struct({ threadId: Schema.String })
const BrowserConsole = Schema.Struct({ entries: Schema.Array(BrowserConsoleEntry) })
const BrowserNetwork = Schema.Struct({ entries: Schema.Array(BrowserNetworkEntry) })
const BrowserScreenshot = Schema.Struct({ base64: Schema.String })
/** Whether the thread has a browser running now: answered from the supervisor's registry, never by starting one. */
const BrowserStatus = Schema.Struct({ open: Schema.Boolean })

export const browserNavigate = defineOperation({
  id: 'browser.navigate',
  kind: 'mutation',
  description: 'Open a URL in the thread worker browser. Runs only when the user asked.',
  input: BrowserNavigateInput,
  output: BrowserDone,
  error: BrowserRefused,
})
export const browserStatus = defineOperation({
  id: 'browser.status',
  kind: 'query',
  description: 'Tell whether the thread has a browser open now, without starting one.',
  input: BrowserThread,
  output: BrowserStatus,
  error: BrowserRefused,
})
export const browserSnapshot = defineOperation({
  id: 'browser.snapshot',
  kind: 'query',
  description: 'Read the thread browser page as role, name and a ref per element.',
  input: BrowserThread,
  output: BrowserSnapshot,
  error: BrowserRefused,
})
export const browserClick = defineOperation({
  id: 'browser.click',
  kind: 'mutation',
  description: 'Click an element of the latest snapshot. Runs only when the user asked.',
  input: BrowserReferenceInput,
  output: BrowserDone,
  error: BrowserRefused,
})
export const browserFill = defineOperation({
  id: 'browser.fill',
  kind: 'mutation',
  description: 'Fill an element of the latest snapshot. Runs only when the user asked.',
  input: BrowserFillInput,
  output: BrowserDone,
  error: BrowserRefused,
})
export const browserScreenshot = defineOperation({
  id: 'browser.screenshot',
  kind: 'query',
  description: 'Capture the thread browser page as a PNG.',
  input: BrowserThread,
  output: BrowserScreenshot,
  error: BrowserRefused,
})
export const browserConsole = defineOperation({
  id: 'browser.console',
  kind: 'query',
  description: 'Read the bounded console messages of the thread browser.',
  input: BrowserThread,
  output: BrowserConsole,
  error: BrowserRefused,
})
export const browserNetwork = defineOperation({
  id: 'browser.network',
  kind: 'query',
  description: 'Read the bounded request metadata of the thread browser, never a body.',
  input: BrowserThread,
  output: BrowserNetwork,
  error: BrowserRefused,
})
export const browserClose = defineOperation({
  id: 'browser.close',
  kind: 'mutation',
  description: 'Close the thread browser and its isolated profile. Runs only when the user asked.',
  input: BrowserThread,
  output: BrowserDone,
  error: BrowserRefused,
})

export const operations = [
  browserNavigate,
  browserStatus,
  browserSnapshot,
  browserClick,
  browserFill,
  browserScreenshot,
  browserConsole,
  browserNetwork,
  browserClose,
] as const

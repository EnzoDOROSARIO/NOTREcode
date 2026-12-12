import { Effect, Option, Schema } from 'effect'
import { BrowserRefused } from './contracts.ts'
import { SidecarConsole, SidecarNetwork, SidecarScreenshot, SidecarSnapshot } from './protocol.ts'
import { makeBrowserSupervisor, type BrowserSessionInfo } from './supervisor.ts'

/**
 * The seam a driver implements, in NOTREcode terms: every method is one thread's browser, every failure is a
 * `BrowserRefused` that names the next step. A second adapter (Chrome DevTools MCP, agent-browser) implements this and
 * the operations below do not change; today there is one, the Playwright sidecar.
 */
interface BrowserDriver {
  readonly navigate: (input: { readonly threadId: string; readonly url: string }) => Effect.Effect<void, BrowserRefused>
  /** Whether the thread's browser runs now; a read that never starts one. */
  readonly isOpen: (threadId: string) => Effect.Effect<boolean>
  readonly snapshot: (threadId: string) => Effect.Effect<typeof SidecarSnapshot.Type, BrowserRefused>
  readonly click: (input: { readonly threadId: string; readonly ref: string }) => Effect.Effect<void, BrowserRefused>
  readonly fill: (input: { readonly threadId: string; readonly ref: string; readonly value: string }) => Effect.Effect<void, BrowserRefused>
  readonly screenshot: (threadId: string) => Effect.Effect<string, BrowserRefused>
  readonly console: (threadId: string) => Effect.Effect<typeof SidecarConsole.Type, BrowserRefused>
  readonly network: (threadId: string) => Effect.Effect<typeof SidecarNetwork.Type, BrowserRefused>
  /** The pid and the profile directory of a thread's session: what a test and a diagnostics view read, never a payload. */
  readonly describe: (threadId: string) => Effect.Effect<BrowserSessionInfo, BrowserRefused>
  readonly close: (threadId: string) => Effect.Effect<void>
  readonly closeAll: Effect.Effect<void>
}

const decode = <A>(schema: Schema.Codec<A, unknown>, value: unknown, what: string) => {
  const decoded = Schema.decodeUnknownOption(schema)(value)
  if (Option.isSome(decoded)) return Effect.succeed(decoded.value)
  return Effect.fail(
    new BrowserRefused({
      message: `the browser sidecar answered an unexpected ${what}`,
      hint: 'Update the agent-browser plugin and restart it: a sidecar from another version talks a different wire.',
    }),
  )
}

/** The Playwright sidecar driver: one child process per thread, opened lazily by the supervisor. */
export const makeSidecarDriver = (options: { readonly profileRoot?: string | undefined } = {}) =>
  Effect.map(makeBrowserSupervisor(options), supervisor => {
    const driver: BrowserDriver = {
      navigate: input => Effect.asVoid(supervisor.call({ threadId: input.threadId, body: { method: 'navigate', url: input.url } })),
      isOpen: threadId => supervisor.isOpen(threadId),
      snapshot: threadId => Effect.flatMap(supervisor.call({ threadId, body: { method: 'snapshot' } }), value => decode(SidecarSnapshot, value, 'snapshot')),
      click: input => Effect.asVoid(supervisor.call({ threadId: input.threadId, body: { method: 'click', ref: input.ref } })),
      fill: input => Effect.asVoid(supervisor.call({ threadId: input.threadId, body: { method: 'fill', ref: input.ref, value: input.value } })),
      screenshot: threadId =>
        Effect.flatMap(supervisor.call({ threadId, body: { method: 'screenshot' } }), value =>
          Effect.map(decode(SidecarScreenshot, value, 'screenshot'), shot => shot.base64),
        ),
      console: threadId => Effect.flatMap(supervisor.call({ threadId, body: { method: 'console' } }), value => decode(SidecarConsole, value, 'console')),
      network: threadId => Effect.flatMap(supervisor.call({ threadId, body: { method: 'network' } }), value => decode(SidecarNetwork, value, 'network')),
      describe: threadId => supervisor.session(threadId),
      close: threadId => supervisor.close(threadId),
      closeAll: supervisor.closeAll,
    }
    return driver
  })

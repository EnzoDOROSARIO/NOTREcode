import { assert, describe, it } from '@effect/vitest'
import { bootFailureView } from '../src/web/boot-failure.ts'

/**
 * The blank-page guard: a page whose boot threw renders what happened and the next step. Over plain HTTP the browser has
 * no `crypto.subtle`, which is exactly the failure the VPS trial hit; the screen must name the two ways to a secure
 * origin (HTTPS through `tailscale serve`, or an SSH tunnel to loopback) instead of showing nothing.
 */

const insecure = () =>
  bootFailureView({
    error: new Error('crypto.subtle is unavailable; browsers expose it only in secure contexts'),
    secureContext: false,
    origin: 'http://100.117.188.61:7340',
  })

describe('boot failure', () => {
  it('names an HTTPS origin and an SSH tunnel when the page has no secure context', () => {
    const view = insecure()
    const steps = view.steps.join('\n')
    assert.include(steps, 'tailscale serve --bg 7340', 'the HTTPS path is copyable')
    assert.include(steps, 'ssh -N -L 7340:127.0.0.1:7340', 'the tunnel path is copyable')
    assert.include(steps, 'https://', 'it says to open the HTTPS link')
    assert.include(view.message, 'crypto.subtle is unavailable', "the browser's own message is kept")
    assert.isAbove(view.hint.length, 0, 'the screen explains why')
  })

  it('reads the port from the origin it opened on', () => {
    const view = bootFailureView({ error: 'boom', secureContext: false, origin: 'http://192.168.1.44:9000' })
    const steps = view.steps.join('\n')
    assert.include(steps, 'tailscale serve --bg 9000')
    assert.include(steps, 'ssh -N -L 9000:127.0.0.1:9000')
  })

  it('keeps to the reload and serve commands when the context is secure', () => {
    const view = bootFailureView({ error: 'boom', secureContext: true, origin: 'http://127.0.0.1:7340' })
    assert.strictEqual(view.title, 'This page could not start')
    assert.notInclude(view.steps.join('\n'), 'tailscale', 'a secure page needs no HTTPS guidance')
    assert.include(view.steps.join('\n'), 'Reload the page.')
  })
})

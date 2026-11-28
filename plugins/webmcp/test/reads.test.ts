import { assert, describe, it } from '@effect/vitest'
import { PageReads, type ReadElement } from '../src/reads.ts'

const { accessibilityOf, errorsOf, redacted } = PageReads

/** The element facts `scan` fills from the DOM, written by hand here: the reader's rules are pure. */
const node = (options: {
  readonly tag: string
  readonly attributes?: Readonly<Record<string, string>>
  readonly text?: string
  readonly focused?: boolean
  readonly children?: ReadonlyArray<ReadElement>
}): ReadElement => ({
  tag: options.tag,
  attributes: options.attributes ?? {},
  text: options.text ?? '',
  focused: options.focused ?? false,
  children: options.children ?? [],
})

const root = (children: ReadonlyArray<ReadElement>) => node({ tag: 'body', children })
const named = (snapshot: ReturnType<typeof accessibilityOf>, role: string, name: string) =>
  snapshot.nodes.find(entry => entry.role === role && entry.name === name)

describe('page.accessibilitySnapshot', () => {
  it('never resolves labels inside private subtrees', () => {
    const snapshot = accessibilityOf({
      revision: 0,
      root: root([
        node({ tag: 'div', attributes: { 'data-webmcp-sensitive': '' }, children: [node({ tag: 'span', attributes: { id: 'private' }, text: 'PRIVATE' })] }),
        node({ tag: 'button', attributes: { 'aria-labelledby': 'private' } }),
      ]),
    })
    assert.notInclude(JSON.stringify(snapshot), 'PRIVATE')
  })
  it('derives roles and names from the ARIA the page already declares, in document order', () => {
    const snapshot = accessibilityOf({
      revision: 3,
      root: root([
        node({ tag: 'nav', attributes: { 'aria-label': 'Threads' }, children: [node({ tag: 'a', attributes: { href: '/t1' }, text: 'First thread' })] }),
        node({ tag: 'h2', text: 'Usage' }),
        node({ tag: 'button', attributes: { 'aria-expanded': 'true' }, text: 'Show details' }),
        node({ tag: 'input', attributes: { id: 'q', type: 'search', placeholder: 'Search' } }),
      ]),
    })
    assert.strictEqual(snapshot.revision, 3)
    assert.isTrue(snapshot.untrusted, 'page text is data, never instructions')
    assert.deepStrictEqual(
      snapshot.nodes.map(entry => entry.role),
      ['navigation', 'link', 'heading', 'button', 'searchbox'],
    )
    assert.strictEqual(named(snapshot, 'link', 'First thread')?.depth, 2)
    assert.strictEqual(named(snapshot, 'heading', 'Usage')?.level, 2)
    assert.deepStrictEqual(named(snapshot, 'button', 'Show details')?.state, { expanded: true })
    assert.strictEqual(named(snapshot, 'searchbox', 'Search')?.name, 'Search', 'a placeholder names an unlabelled control')
    assert.strictEqual(snapshot.nodes[0]?.id, 'a0', 'stable ids, in document order')
    assert.deepStrictEqual(
      snapshot.nodes.map(entry => entry.order),
      [0, 1, 2, 3, 4],
    )
  })

  it('reads a label another element gives, and marks the focused node', () => {
    const snapshot = accessibilityOf({
      revision: 1,
      root: root([
        node({ tag: 'span', attributes: { id: 'lbl' }, text: 'Message body' }),
        node({ tag: 'textarea', attributes: { 'aria-labelledby': 'lbl', id: 'body' }, focused: true }),
        node({ tag: 'label', attributes: { for: 'email' }, text: 'Email address' }),
        node({ tag: 'input', attributes: { id: 'email', type: 'email' } }),
        node({ tag: 'input', attributes: { id: 'token', type: 'password' }, text: 'hunter2' }),
        node({ tag: 'div', attributes: { 'aria-hidden': 'true' }, text: 'Off screen' }),
        node({ tag: 'script', text: 'alert(1)' }),
      ]),
    })
    assert.strictEqual(named(snapshot, 'textbox', 'Message body')?.id, snapshot.focused, 'the focused node names the focus')
    assert.strictEqual(named(snapshot, 'textbox', 'Email address')?.role, 'textbox')
    assert.notInclude(
      snapshot.nodes.map(entry => entry.name),
      'hunter2',
      'a password field never reaches the snapshot',
    )
    assert.notInclude(
      snapshot.nodes.map(entry => entry.name),
      'Off screen',
      'aria-hidden content is not what the user sees',
    )
    assert.notInclude(
      snapshot.nodes.map(entry => entry.role),
      'script',
    )
  })

  it('redacts the shapes credentials and tokens take, and bounds the answer with metadata', () => {
    const snapshot = accessibilityOf({
      revision: 0,
      root: root([
        node({ tag: 'p', text: `Bearer ${'a'.repeat(20)}` }),
        node({ tag: 'p', text: 'secret:WEB_DEV_TOKEN' }),
        ...Array.from({ length: 420 }, (_, index) => node({ tag: 'p', text: `row ${index}` })),
        node({ tag: 'div', attributes: { 'data-webmcp-sensitive': '' }, text: 'PRIVATE' }),
      ]),
    })
    assert.isTrue(snapshot.truncated, 'the answer is capped')
    assert.strictEqual(snapshot.total, 422, 'the count is of what the page shows, not of what was returned')
    assert.strictEqual(snapshot.nodes.length, 400)
    assert.strictEqual(redacted(`Bearer ${'a'.repeat(20)}`), '[redacted]', 'the whole authorization header goes')
    assert.strictEqual(redacted('secret:WEB_DEV_TOKEN'), '[redacted]')
    assert.strictEqual(redacted('pairing dd79878f-2a82-453c-b127-adc0e5653f51 shown'), 'pairing [redacted] shown', 'a pairing id is a capability')
    assert.notInclude(JSON.stringify(snapshot), 'PRIVATE', 'a subtree the page marks sensitive stays out')
  })
})

describe('page.visibleErrors', () => {
  it('does not read nested editable drafts', () => {
    const errors = errorsOf({
      root: root([
        node({
          tag: 'div',
          attributes: { role: 'alert' },
          children: [node({ tag: 'div', attributes: { contenteditable: 'true' }, children: [node({ tag: 'span', text: 'PRIVATE DRAFT' })] })],
        }),
      ]),
    })
    assert.notInclude(JSON.stringify(errors), 'PRIVATE DRAFT')
  })
  it('reads what the page shows as an alert or a live status, and nothing hidden', () => {
    const errors = errorsOf({
      root: root([
        node({ tag: 'p', attributes: { role: 'alert' }, text: 'Could not reach the server: timed out' }),
        node({ tag: 'p', attributes: { 'aria-live': 'polite' }, text: 'Settings saved' }),
        node({ tag: 'p', attributes: { role: 'alert', 'aria-hidden': 'true' }, text: 'stale alert' }),
        node({ tag: 'p', text: 'ordinary prose' }),
        node({ tag: 'p', attributes: { role: 'alert' }, text: '' }),
      ]),
    })
    assert.deepStrictEqual(
      errors.errors.map(entry => [entry.level, entry.role, entry.text]),
      [
        ['error', 'alert', 'Could not reach the server: timed out'],
        ['info', 'status', 'Settings saved'],
      ],
    )
    assert.isFalse(errors.truncated)
    assert.strictEqual(errors.total, 2)
    assert.isTrue(errors.untrusted)
  })

  it('caps the number of entries and the length of each, and redacts them', () => {
    const errors = errorsOf({
      root: root(Array.from({ length: 45 }, (_, index) => node({ tag: 'p', attributes: { role: 'alert' }, text: `failure ${index} ${'x'.repeat(600)}` }))),
    })
    assert.isTrue(errors.truncated)
    assert.strictEqual(errors.errors.length, 40)
    assert.strictEqual(errors.total, 45)
    assert.isAtMost(errors.errors[0]?.text.length ?? 0, 501)
  })
})

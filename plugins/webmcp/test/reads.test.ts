import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { PageAccessibilitySnapshot } from '../src/contracts.ts'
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
      renderRevision: 0,
      root: root([
        node({ tag: 'div', attributes: { 'data-webmcp-sensitive': '' }, children: [node({ tag: 'span', attributes: { id: 'private' }, text: 'PRIVATE' })] }),
        node({ tag: 'button', attributes: { 'aria-labelledby': 'private' } }),
      ]),
    })
    assert.notInclude(JSON.stringify(snapshot), 'PRIVATE')
  })
  it('derives roles and names from the ARIA the page already declares, in document order', () => {
    const snapshot = accessibilityOf({
      renderRevision: 3,
      root: root([
        node({ tag: 'nav', attributes: { 'aria-label': 'Threads' }, children: [node({ tag: 'a', attributes: { href: '/t1' }, text: 'First thread' })] }),
        node({ tag: 'h2', text: 'Usage' }),
        node({ tag: 'button', attributes: { 'aria-expanded': 'true' }, text: 'Show details' }),
        node({ tag: 'input', attributes: { id: 'q', type: 'search', placeholder: 'Search' } }),
      ]),
    })
    assert.strictEqual(snapshot.renderRevision, 3)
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
      renderRevision: 1,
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
      renderRevision: 0,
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

/**
 * A page's answer carries two counters: the ui-control frame's `revision` (commands applied) and the render clock
 * (frames seen, what `page.wait` takes). The second one is `renderRevision` everywhere, and `page.wait` still accepts
 * the field it used to take, for one release.
 */
describe('the render counter a page answers', () => {
  /** A page whose render clock stands at `revision`, and whose next wait reaches `waited`. */
  const pageAt = (options: { readonly revision: number; readonly waited: number }) => {
    const waits: Array<{ readonly after: number; readonly timeoutMs: number }> = []
    return {
      waits,
      reads: {
        document: () => undefined,
        state: () => ({ renderRevision: options.waited }),
        renderRevision: () => options.revision,
        wait: (input: { readonly after: number; readonly timeoutMs: number }) => {
          waits.push(input)
          return Promise.resolve({ waited: input.after < options.waited, renderRevision: options.waited })
        },
      },
    }
  }

  const toolNamed = (reads: Parameters<typeof PageReads.readTools>[0], name: string) => {
    const tool = PageReads.readTools(reads).find(candidate => candidate.name === name)
    if (tool === undefined) throw new Error(`${name} is a read the page registers`)
    return tool
  }

  it('is named renderRevision in the answer the page publishes, and never revision', () => {
    const answered = Schema.decodeUnknownSync(PageAccessibilitySnapshot)({
      renderRevision: 7,
      nodes: [],
      total: 0,
      truncated: false,
      untrusted: true,
    })
    assert.strictEqual(answered.renderRevision, 7)
    assert.notProperty(answered, 'revision', 'the frame keeps `revision`: this counter is the render one')
  })

  it('is what page.wait takes, and what it answers, under its own name', async () => {
    const { reads, waits } = pageAt({ revision: 2, waited: 6 })
    const answered = await toolNamed(reads, 'page.wait').execute({ renderRevision: 2, timeoutMs: 1000 })
    assert.deepStrictEqual(waits, [{ after: 2, timeoutMs: 1000 }])
    assert.strictEqual(answered.structuredContent?.renderRevision, 6)
    assert.notProperty(answered.structuredContent ?? {}, 'revision')
  })

  it('still takes the old field, deprecated for one release, and says so', async () => {
    const { reads, waits } = pageAt({ revision: 5, waited: 9 })
    const wait = toolNamed(reads, 'page.wait')
    assert.include(wait.description, 'deprecated', 'the description names the old field as the deprecated one')
    const answered = await wait.execute({ after: 5 })
    assert.deepStrictEqual(waits, [{ after: 5, timeoutMs: 5000 }])
    assert.strictEqual(answered.structuredContent?.waited, true)
  })

  it('is the number accessibilityOf reports with the nodes it read', () => {
    const snapshot = accessibilityOf({ renderRevision: 3, root: root([node({ tag: 'button', text: 'Save' })]) })
    assert.strictEqual(snapshot.renderRevision, 3)
    assert.notProperty(snapshot, 'revision')
  })
})

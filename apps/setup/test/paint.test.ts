import { describe, expect, it } from '@effect/vitest'
import { CatalogView } from '@maocode/discover-ui/view'
import { Paint, type PaintTarget } from '../src/paint.ts'

type Recorded =
  | {
      readonly kind: 'element'
      readonly tag: string
      readonly className: string
      readonly attributes: Readonly<Record<string, string>>
      readonly children: ReadonlyArray<Recorded>
    }
  | { readonly kind: 'text'; readonly value: string }

/** A document that records what it is asked for: enough to prove what a painter is allowed to do. */
const recorder = () => {
  const target: PaintTarget<Recorded> = {
    element: tag => {
      const attributes: Record<string, string> = {}
      let className = ''
      const children: Array<Recorded> = []
      return {
        setAttribute: (name, value) => {
          attributes[name] = value
        },
        setClassName: value => {
          className = value
        },
        append: nodes => {
          children.push(...nodes)
          return { kind: 'element', tag, className, attributes, children }
        },
      }
    },
    text: value => ({ kind: 'text', value }),
  }
  return target
}

const texts = (node: Recorded): ReadonlyArray<string> => (node.kind === 'text' ? [node.value] : node.children.flatMap(child => texts(child)))

const elements = (node: Recorded): ReadonlyArray<Extract<Recorded, { kind: 'element' }>> =>
  node.kind === 'text' ? [] : [node, ...node.children.flatMap(child => elements(child))]

describe('the painter', () => {
  it('turns every string into a text node, so catalog prose is never parsed as markup', () => {
    const card = Paint.of(
      recorder(),
      CatalogView.card(
        {
          id: 'goals',
          source: 'builtin',
          description: 'goals <b>and</b> rounds',
          pitch: null,
          readme: null,
          version: null,
          enabledByDefault: true,
          permissions: [],
          operations: [],
          settings: [],
          keySettings: [],
          useCases: [],
          screenshots: [],
          recordings: [],
          features: [],
          featuresSource: 'none',
          missing: [],
        },
        { href: '#plugin-goals' },
      ),
    )
    expect(texts(card)).toContain('goals <b>and</b> rounds')
    expect(elements(card).some(element => element.tag === 'b')).toBe(false)
    expect(texts(card).some(text => text === 'and')).toBe(false)
  })

  it('sets attributes one by one and keeps the class name the view chose', () => {
    const painted = Paint.of(
      recorder(),
      CatalogView.el('a', { className: 'link', attributes: { href: '#plugin-goals', 'aria-label': 'goals' }, children: ['open'] }),
    )
    expect(painted.kind).toBe('element')
    if (painted.kind !== 'element') return
    expect(painted.className).toBe('link')
    expect(painted.attributes).toEqual({ href: '#plugin-goals', 'aria-label': 'goals' })
    expect(texts(painted)).toEqual(['open'])
  })

  it('renders a disabled attribute as the string a document takes', () => {
    const painted = Paint.of(recorder(), CatalogView.el('button', { attributes: { disabled: true, type: 'button' }, children: ['apply'] }))
    expect(painted.kind === 'element' ? painted.attributes['disabled'] : undefined).toBe('true')
  })
})

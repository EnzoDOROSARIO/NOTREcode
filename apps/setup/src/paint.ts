import type { ViewChild, ViewElement } from '@maocode/discover-ui/view'

/**
 * The painter: the only place the shared view tree meets a document. Every string becomes a text node through the
 * target's text(), so catalog prose and anything a person typed stay text — there is no markup entry point here to make
 * a string markup by accident, and a test renders a whole tree without a browser.
 */
export interface PaintTarget<Node> {
  readonly element: (tag: string) => {
    readonly setAttribute: (name: string, value: string) => void
    readonly setClassName: (value: string) => void
    readonly append: (children: ReadonlyArray<Node>) => Node
  }
  readonly text: (value: string) => Node
}

const paint = <Node>(target: PaintTarget<Node>, view: ViewChild): Node => {
  if (typeof view === 'string') return target.text(view)
  const element = target.element(view.tag)
  if (view.className !== undefined) element.setClassName(view.className)
  for (const [name, value] of Object.entries(view.attributes ?? {})) if (value !== undefined) element.setAttribute(name, String(value))
  return element.append((view.children ?? []).map(child => paint(target, child)))
}

/** The browser's target: real elements, real text nodes, attributes set one by one. */
const domTarget = (document: Document): PaintTarget<Node> => ({
  element: tag => {
    const element = document.createElement(tag)
    return {
      setAttribute: (name, value) => element.setAttribute(name, value),
      setClassName: value => {
        element.className = value
      },
      append: children => {
        element.append(...children)
        return element
      },
    }
  },
  text: value => document.createTextNode(value),
})

/** Replace a host element's content with one view tree: the app re-renders whole steps, never patches in place. */
const mount = (document: Document, host: HTMLElement, view: ViewElement) => {
  host.replaceChildren(paint(domTarget(document), view))
}

/** The painter as one namespace: a generic tree walk, the browser's target, and the mount an entry calls. */
export class Paint {
  static readonly of = paint
  static readonly domTarget = domTarget
  static readonly mount = mount
}

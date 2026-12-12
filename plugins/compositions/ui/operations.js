// The Operations frame, laid out as an API reference (Swagger UI, Stripe's API docs): one folding section per namespace
// with its count, one line per operation with its kind as a method badge, its name, its description and who implements
// it, and the plan opening inline under the line it belongs to. `operations-view.js` decides what is listed.
const { group, counts, extended, unprovided } = globalThis.operationsView
const pending = new Map()
let seq = 0
const invoke = (operation, input) =>
  new Promise((resolve, reject) => {
    const id = String(++seq)
    pending.set(id, { resolve, reject })
    parent.postMessage({ type: 'notre.invoke', id, operation, input }, '*')
  })
const list = document.getElementById('operations')
const count = document.getElementById('count')
const filter = document.getElementById('filter')
const kinds = document.getElementById('kinds')
const only = document.getElementById('only')
/** The page's design tokens, sent with `notre.init` and again as `notre.theme`: the frame paints in the page's colours. */
const paint = theme => {
  if (theme === undefined || theme === null) return
  for (const [name, value] of Object.entries(theme.tokens ?? {})) document.documentElement.style.setProperty(name, value)
  document.documentElement.style.colorScheme = theme.scheme
}
const text = (tag, content, className) => {
  const element = document.createElement(tag)
  element.textContent = content
  if (className) element.className = className
  return element
}
// `view` is the panel's Table | Graph choice: the page keeps it in the address bar for this panel (`notre.url`), so a
// reload or a link reopens each Operations panel as it was.
const state = { loaded: [], kind: '', only: '', open: new Set(), plans: new Map(), expanded: new Set(), view: 'table', graph: 'idle' }
const views = new Set(['table', 'graph'])
const filters = () => ({ query: filter.value, kind: state.kind, only: state.only })
const filtering = () => filter.value.trim() !== '' || state.kind !== '' || state.only !== ''

const segmented = (element, options, value, pick) => {
  element.replaceChildren(
    ...options.map(option => {
      const button = text('button', option.label)
      button.type = 'button'
      button.setAttribute('aria-pressed', String(option.value === value))
      button.dataset.value = option.value
      button.addEventListener('click', () => pick(option.value))
      return button
    }),
  )
}

const badgeWords = { query: 'Query', mutation: 'Mutation', stream: 'Stream', subscription: 'Sub' }

/** A card of the graph opens its plugin's page beside this panel. */
const openPlugin = plugin => parent.postMessage({ type: 'notre.open', kind: 'plugin', params: { plugin }, beside: true }, '*')

/** The graph's script, fetched the first time someone picks Graph: the table needs none of it. */
const loadGraph = () => {
  if (state.graph !== 'idle' && state.graph !== 'failed') return
  state.graph = 'loading'
  const script = document.createElement('script')
  script.src = 'operations-graph.js'
  script.addEventListener('load', () => {
    state.graph = 'ready'
    render()
  })
  script.addEventListener('error', () => {
    state.graph = 'failed'
    render()
  })
  document.head.append(script)
}

const graphView = plan => {
  if (state.graph === 'idle') loadGraph()
  if (state.graph === 'ready') return globalThis.operationsGraph.draw(plan, { open: openPlugin })
  if (state.graph !== 'failed') return text('p', 'Drawing the graph…', 'muted')
  const box = document.createElement('div')
  const retry = text('button', 'Retry')
  retry.type = 'button'
  retry.addEventListener('click', () => {
    loadGraph()
    render()
  })
  box.append(text('p', 'The graph could not load.', 'unresolved'), retry)
  return box
}

const planView = operation => {
  const plan = state.plans.get(operation)
  // A seam whose provider is not enabled has no plan to draw, and that is no error: it is muted, never red.
  const seam = unprovided(state.loaded.find(each => each.id === operation) ?? {})
  const box = document.createElement('div')
  box.className = 'plan'
  if (plan === undefined) {
    box.append(text('p', 'Reading the plan…', 'muted'))
    return box
  }
  if (plan.error !== undefined) {
    const retry = text('button', 'Retry')
    retry.type = 'button'
    retry.addEventListener('click', () => explain(operation))
    box.append(text('p', plan.error, seam ? 'muted' : 'unresolved'), retry)
    return box
  }
  const facts = text('p', `Generation ${plan.generation} · ${plan.direct ? 'compiles to its implementation' : `${plan.steps.length} steps`}`, 'muted')
  const header = document.createElement('div')
  header.className = 'plan-head'
  header.append(facts)
  box.append(header)
  if (plan.steps.length === 0) {
    box.append(text('p', seam ? 'No provider is enabled for this seam.' : 'Nothing implements this operation.', seam ? 'muted' : 'unresolved'))
    return box
  }
  const graphed = state.view === 'graph'
  const toggle = document.createElement('div')
  toggle.className = 'segmented'
  toggle.setAttribute('role', 'group')
  toggle.setAttribute('aria-label', 'Show the plan as')
  segmented(
    toggle,
    [
      { value: 'table', label: 'Table' },
      { value: 'graph', label: 'Graph' },
    ],
    graphed ? 'graph' : 'table',
    value => {
      state.view = value
      parent.postMessage({ type: 'notre.url', values: { view: value } }, '*')
      render()
      toggle.ownerDocument.querySelector(`li[data-operation="${CSS.escape(operation)}"] .plan-head button[data-value="${value}"]`)?.focus()
    },
  )
  header.append(toggle)
  if (graphed) {
    box.append(graphView(plan))
    return box
  }
  const table = document.createElement('table')
  const head = document.createElement('tr')
  head.append(text('th', 'Phase'), text('th', 'Contribution'), text('th', 'Placed by'))
  table.append(head)
  for (const step of plan.steps) {
    const line = document.createElement('tr')
    line.append(text('td', step.phase, 'phase'), text('td', step.contribution, 'mono'), text('td', step.placedBy.join(', '), 'muted'))
    table.append(line)
  }
  box.append(table)
  box.append(text('p', `Winning implementation: ${plan.impl.winner}`, 'muted'))
  for (const lost of plan.impl.shadowed) box.append(text('p', `Shadowed ${lost.contribution}: ${lost.lostBecause}`, 'muted'))
  for (const skipped of plan.skipped) box.append(text('p', `Skipped ${skipped.contribution}: ${skipped.why}`, 'muted'))
  return box
}

const row = operation => {
  const item = document.createElement('li')
  item.dataset.operation = operation.id
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'op'
  const open = state.open.has(operation.id)
  button.setAttribute('aria-expanded', String(open))
  button.title = operation.id
  const aside = document.createElement('span')
  aside.className = 'aside'
  if (unprovided(operation)) aside.append(text('span', 'seam · no provider enabled', 'muted'))
  else if (operation.unresolved !== null) aside.append(text('span', 'unresolved', 'unresolved'))
  else aside.append(text('span', operation.implementedBy ?? '', 'muted'))
  if (extended(operation)) aside.append(text('span', `+${operation.contributions - 1}`, 'chip'))
  button.append(
    text('span', badgeWords[operation.kind] ?? operation.kind, `badge ${operation.kind}`),
    text('span', operation.name, 'name'),
    text('span', operation.description, 'desc'),
    aside,
  )
  button.addEventListener('click', () => {
    if (state.open.has(operation.id)) state.open.delete(operation.id)
    else {
      state.open.add(operation.id)
      if (!state.plans.has(operation.id)) explain(operation.id)
    }
    render()
  })
  item.append(button)
  if (open) item.append(planView(operation.id))
  return item
}

const section = entry => {
  const open = filtering() || state.expanded.has(entry.namespace)
  const wrap = document.createElement('section')
  wrap.className = 'group'
  wrap.dataset.namespace = entry.namespace
  const head = document.createElement('button')
  head.type = 'button'
  head.className = 'group-head'
  head.setAttribute('aria-expanded', String(open))
  head.append(text('span', '', 'chevron'), text('span', entry.namespace, 'namespace'), text('span', String(entry.rows.length), 'count'))
  head.addEventListener('click', () => {
    if (filtering()) return
    if (state.expanded.has(entry.namespace)) state.expanded.delete(entry.namespace)
    else state.expanded.add(entry.namespace)
    render()
  })
  wrap.append(head)
  if (open) {
    const rows = document.createElement('ol')
    rows.className = 'ops'
    rows.append(...entry.rows.map(row))
    wrap.append(rows)
  }
  return wrap
}

const render = () => {
  const total = counts(state.loaded)
  segmented(
    kinds,
    [
      { value: '', label: `All ${total.all}` },
      { value: 'query', label: `Queries ${total.query}` },
      { value: 'mutation', label: `Mutations ${total.mutation}` },
      { value: 'stream', label: `Streams ${total.stream}` },
      { value: 'subscription', label: `Subscriptions ${total.subscription}` },
    ].filter(option => option.value === '' || total[option.value] > 0),
    state.kind,
    value => {
      state.kind = value
      render()
    },
  )
  segmented(
    only,
    [
      { value: '', label: 'Any' },
      { value: 'extended', label: `Extended ${total.extended}` },
      { value: 'unresolved', label: `Unresolved ${total.unresolved}` },
    ].filter(option => option.value !== 'unresolved' || total.unresolved > 0),
    state.only,
    value => {
      state.only = value
      render()
    },
  )
  const groups = group(state.loaded, filters())
  const shown = groups.reduce((sum, entry) => sum + entry.rows.length, 0)
  count.textContent = String(shown)
  list.replaceChildren(...(groups.length === 0 ? [text('p', 'No operation matches the filters.', 'empty')] : groups.map(section)))
}

const failure = (message, retry) => {
  const retryButton = text('button', 'Retry')
  retryButton.type = 'button'
  retryButton.addEventListener('click', retry)
  const box = document.createElement('div')
  box.className = 'error'
  box.setAttribute('role', 'alert')
  box.append(text('p', message), retryButton)
  list.replaceChildren(box)
}

const explain = operation =>
  invoke('operations.explain', { operation }).then(
    plan => {
      state.plans.set(operation, plan)
      render()
    },
    error => {
      state.plans.set(operation, { error: `${operation}: ${error.message}` })
      render()
    },
  )
const load = () =>
  invoke('operations.list', {}).then(
    listing => {
      state.loaded = listing.operations
      render()
    },
    error => failure(error.message, load),
  )
filter.addEventListener('input', render)
addEventListener('keydown', event => {
  if (event.key !== 'Escape' || state.open.size === 0) return
  state.open.clear()
  render()
})
addEventListener('message', event => {
  const data = event.data
  if (data?.type === 'notre.init' || data?.type === 'notre.theme') paint(data.theme)
  const view = data?.type === 'notre.init' ? data.url?.view : data?.type === 'notre.url' ? data.values?.view : undefined
  if (views.has(view) && view !== state.view) {
    state.view = view
    if (data.type === 'notre.url') render()
  }
  if (data?.type === 'notre.init') load()
  if (data?.type !== 'notre.result') return
  const waiter = pending.get(data.id)
  pending.delete(data.id)
  if (waiter === undefined) return
  if (data.ok) waiter.resolve(data.output)
  else waiter.reject(data.error)
})

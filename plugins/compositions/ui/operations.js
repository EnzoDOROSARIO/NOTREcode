const pending = new Map()
let seq = 0
const invoke = (operation, input) =>
  new Promise((resolve, reject) => {
    const id = String(++seq)
    pending.set(id, { resolve, reject })
    parent.postMessage({ type: 'mao.invoke', id, operation, input }, '*')
  })
const list = document.getElementById('operations')
const detail = document.getElementById('detail')
const count = document.getElementById('count')
const filter = document.getElementById('filter')
/** The page's design tokens, sent with `mao.init` and again as `mao.theme`: the frame paints in the page's colours. */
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
const row = operation => {
  const item = document.createElement('li')
  const button = document.createElement('button')
  button.type = 'button'
  const meta = document.createElement('div')
  meta.className = 'meta'
  meta.append(
    text('span', operation.kind),
    text('span', operation.implementedBy ?? 'no implementation', operation.unresolved === null ? '' : 'unresolved'),
    text('span', `${operation.contributions} contribution${operation.contributions === 1 ? '' : 's'}${operation.direct ? ' · direct' : ''}`),
  )
  button.append(text('div', operation.id, 'id'), meta)
  if (operation.unresolved !== null) button.append(text('div', operation.unresolved, 'unresolved'))
  button.addEventListener('click', () => explain(operation.id))
  item.append(button)
  return item
}
const matching = operation => {
  const wanted = filter.value.trim().toLowerCase()
  if (wanted === '') return true
  return [operation.id, operation.kind, operation.implementedBy ?? '', operation.unresolved ?? ''].some(field => field.toLowerCase().includes(wanted))
}
let loaded = []
const render = () => {
  const shown = loaded.filter(matching)
  count.textContent = shown.length === loaded.length ? `${loaded.length} operations` : `${shown.length} of ${loaded.length} operations`
  list.replaceChildren(...(shown.length === 0 ? [text('li', 'No operation matches.', 'empty')] : shown.map(operation => row(operation))))
}
const failure = (message, retry) => {
  const retryButton = document.createElement('button')
  retryButton.type = 'button'
  retryButton.append(text('span', 'Retry'))
  retryButton.addEventListener('click', retry)
  detail.replaceChildren(text('p', message, 'unresolved'), retryButton)
  detail.hidden = false
}
const renderPlan = plan => {
  const heading = text('h2', `${plan.operationId} · generation ${plan.generation}${plan.direct ? ' · direct' : ''}`)
  const close = document.createElement('button')
  close.type = 'button'
  close.append(text('span', 'Close'))
  close.addEventListener('click', () => {
    detail.hidden = true
    detail.replaceChildren()
  })
  const steps = document.createElement('ol')
  steps.className = 'steps'
  for (const step of plan.steps) steps.append(text('li', `${step.phase} · ${step.contribution} · ${step.placedBy.join(', ')}`))
  detail.replaceChildren(heading)
  if (steps.children.length === 0) detail.append(text('p', 'This operation has no plan: nothing implements it.', 'unresolved'))
  else detail.append(steps)
  detail.append(text('p', `winning implementation: ${plan.impl.winner}`, 'meta'))
  for (const lost of plan.impl.shadowed) detail.append(text('p', `shadowed ${lost.contribution}: ${lost.lostBecause}`, 'meta'))
  for (const skipped of plan.skipped) detail.append(text('p', `skipped ${skipped.contribution}: ${skipped.why}`, 'meta'))
  detail.append(close)
  detail.hidden = false
}
const explain = operation =>
  invoke('operations.explain', { operation }).then(renderPlan, error => failure(`${operation}: ${error.message}`, () => explain(operation)))
const load = () =>
  invoke('operations.list', {}).then(
    listing => {
      loaded = listing.operations
      render()
    },
    error => failure(error.message, load),
  )
filter.addEventListener('input', render)
addEventListener('keydown', event => {
  if (event.key !== 'Escape' || detail.hidden) return
  detail.hidden = true
  detail.replaceChildren()
})
addEventListener('message', event => {
  const data = event.data
  if (data?.type === 'mao.init' || data?.type === 'mao.theme') paint(data.theme)
  if (data?.type === 'mao.init') load()
  if (data?.type !== 'mao.result') return
  const waiter = pending.get(data.id)
  pending.delete(data.id)
  if (waiter === undefined) return
  if (data.ok) waiter.resolve(data.output)
  else waiter.reject(data.error)
})

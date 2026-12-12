const pending = new Map()
let seq = 0
const invoke = (operation, input) =>
  new Promise((resolve, reject) => {
    const id = String(++seq)
    pending.set(id, { resolve, reject })
    parent.postMessage({ type: 'notre.invoke', id, operation, input }, '*')
  })
const list = document.getElementById('tasks')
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
const details = (item, task) =>
  invoke('tasks.get', { task: task.id }).then(detail => {
    item.querySelector('ul')?.remove()
    const rows = document.createElement('ul')
    for (const row of detail.contributions)
      rows.append(text('li', `${row.participant.id}: ${row.summary} (${row.receipt.verified ? 'signed' : 'signature invalid'})`))
    for (const row of detail.verifications) rows.append(text('li', `verification ${row.attempt}: ${row.passed ? 'passed' : 'failed'}`))
    item.append(rows)
  })
const render = tasks => {
  list.replaceChildren(
    ...(tasks.length === 0
      ? [text('li', 'No tasks published.', 'empty')]
      : tasks.map(task => {
          const item = document.createElement('li')
          const button = document.createElement('button')
          button.type = 'button'
          const head = document.createElement('div')
          head.className = 'meta'
          head.append(
            text('span', task.state, 'state'),
            text('span', `b:${task.id}`),
            text('span', `${task.activeContributors}/${task.maxContributors} contributors · ${task.contributions} contributions`),
            ...(task.lastVerification === null ? [] : [text('span', `verification ${task.lastVerification}`)]),
          )
          button.append(text('div', task.title, 'title'), head)
          button.addEventListener('click', () => details(item, task))
          item.append(button)
          return item
        })),
  )
}
const load = () => invoke('tasks.list', {}).then(render, error => render([]) ?? list.replaceChildren(text('li', error.message, 'empty')))
addEventListener('message', event => {
  const data = event.data
  if (data?.type === 'notre.init' || data?.type === 'notre.theme') paint(data.theme)
  if (data?.type === 'notre.init') load()
  if (data?.type !== 'notre.result') return
  const waiter = pending.get(data.id)
  pending.delete(data.id)
  if (waiter === undefined) return
  if (data.ok) waiter.resolve(data.output)
  else waiter.reject(data.error)
})

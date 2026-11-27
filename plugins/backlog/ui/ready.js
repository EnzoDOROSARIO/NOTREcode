const pending = new Map()
let seq = 0
const invoke = (operation, input) =>
  new Promise((resolve, reject) => {
    const id = String(++seq)
    pending.set(id, { resolve, reject })
    parent.postMessage({ type: 'mao.invoke', id, operation, input }, '*')
  })
const list = document.getElementById('ready')
const text = (tag, content, className) => {
  const element = document.createElement(tag)
  element.textContent = content
  if (className) element.className = className
  return element
}
const why = entry => {
  if (entry.ready) return 'ready'
  return entry.reasons
    .map(reason => {
      switch (reason._tag) {
        case 'BlockedBy':
          return `blocked by b:${reason.item} (${reason.status})`
        case 'OpenChildren':
          return `${reason.items.length} open ${reason.items.length === 1 ? 'child' : 'children'}`
        case 'Claimed':
          return `claimed by ${reason.holder.id}`
        case 'InProgress':
          return `in progress (${reason.status})`
        case 'Closed':
          return reason.status
        default:
          return reason._tag
      }
    })
    .join(' · ')
}
const render = entries => {
  list.replaceChildren(
    ...(entries.length === 0
      ? [text('li', 'Nothing ready.')]
      : entries.map(entry => {
          const row = document.createElement('li')
          const head = document.createElement('header')
          head.append(text('span', `b:${entry.id}`), text('span', entry.status), text('span', entry.priority))
          row.append(head, text('p', entry.title), text('p', why(entry), entry.ready ? 'ready' : undefined))
          return row
        })),
  )
}
const load = () =>
  invoke('backlog.ready', {}).then(render, error => {
    render([])
    list.append(text('li', error.message))
  })
addEventListener('message', event => {
  const data = event.data
  if (data?.type === 'mao.init') load()
  if (data?.type !== 'mao.result') return
  const waiter = pending.get(data.id)
  pending.delete(data.id)
  if (waiter === undefined) return
  if (data.ok) waiter.resolve(data.output)
  else waiter.reject(data.error)
})

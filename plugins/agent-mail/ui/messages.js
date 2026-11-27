const pending = new Map()
let seq = 0
const invoke = (operation, input) =>
  new Promise((resolve, reject) => {
    const id = String(++seq)
    pending.set(id, { resolve, reject })
    parent.postMessage({ type: 'mao.invoke', id, operation, input }, '*')
  })
const list = document.getElementById('mail')
const time = at => (at === null ? '' : new Date(at).toLocaleTimeString())
const render = rows => {
  list.replaceChildren(
    ...(rows.length === 0
      ? [Object.assign(document.createElement('li'), { textContent: 'No messages.' })]
      : rows.map(mail => {
          const item = document.createElement('li')
          const head = document.createElement('header')
          const state = Object.assign(document.createElement('span'), { className: 'state', textContent: mail.state })
          const route = Object.assign(document.createElement('span'), { textContent: `${mail.from.id} → ${mail.to}` })
          const when = Object.assign(document.createElement('span'), {
            textContent: [time(mail.createdAt), time(mail.readAt), time(mail.answeredAt)].filter(Boolean).join(' · '),
          })
          head.append(state, route, when)
          const body = Object.assign(document.createElement('p'), { textContent: mail.reason ?? mail.body })
          item.append(head, body)
          return item
        })),
  )
}
let box = 'all'
const load = () =>
  invoke('agents.read', { box, limit: 100 }).then(render, error => render([{ state: 'error', from: { id: '' }, to: '', body: error.message, createdAt: null }]))
for (const button of document.querySelectorAll('button[data-box]'))
  button.addEventListener('click', () => {
    box = button.dataset.box
    for (const other of document.querySelectorAll('button[data-box]')) other.setAttribute('aria-pressed', String(other === button))
    load()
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

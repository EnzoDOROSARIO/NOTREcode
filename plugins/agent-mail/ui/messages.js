const pending = new Map()
let seq = 0
const invoke = (operation, input) =>
  new Promise((resolve, reject) => {
    const id = String(++seq)
    pending.set(id, { resolve, reject })
    parent.postMessage({ type: 'notre.invoke', id, operation, input }, '*')
  })
const list = document.getElementById('mail')
/** The page's design tokens, sent with `notre.init` and again as `notre.theme`: the frame paints in the page's colours. */
const paint = theme => {
  if (theme === undefined || theme === null) return
  for (const [name, value] of Object.entries(theme.tokens ?? {})) document.documentElement.style.setProperty(name, value)
  document.documentElement.style.colorScheme = theme.scheme
}
const time = at => (at === null ? '' : new Date(at).toLocaleTimeString())
const render = rows => {
  list.replaceChildren(
    ...(rows.length === 0
      ? [Object.assign(document.createElement('li'), { className: 'empty', textContent: 'No messages.' })]
      : rows.map(mail => {
          const item = document.createElement('li')
          const head = Object.assign(document.createElement('div'), { className: 'meta' })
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
  if (data?.type === 'notre.init' || data?.type === 'notre.theme') paint(data.theme)
  if (data?.type === 'notre.init') load()
  if (data?.type !== 'notre.result') return
  const waiter = pending.get(data.id)
  pending.delete(data.id)
  if (waiter === undefined) return
  if (data.ok) waiter.resolve(data.output)
  else waiter.reject(data.error)
})

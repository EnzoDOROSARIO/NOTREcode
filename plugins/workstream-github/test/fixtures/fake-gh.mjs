// A stand-in for the GitHub CLI for the workstream Issues adapter: answers `issue list|create|view|edit|close|reopen`
// and `api repos/<repo>/milestones`, from a JSON state file the test owns, and records every call there. No real `gh`
// runs in tests (it would touch a person's GitHub account), and nothing here reaches the network.
//
// argv: --state <file> <gh args...>
// state: { repo, seq, issues: [{ number, title, body, state, updatedAt }], milestones: [{ number, title, state, updated_at }], calls: [[...args]] }
const fs = process.getBuiltinModule('fs')
const argv = process.argv.slice(2)
const stateFile = argv[1]
const args = argv.slice(2)
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
state.calls.push(args)
const flag = (name, from = args) => {
  const index = from.indexOf(name)
  return index >= 0 ? from[index + 1] : undefined
}
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2))
const stamp = () => {
  state.seq += 1
  return new Date(Date.UTC(2026, 0, 1, 0, 0, state.seq)).toISOString()
}
const issueOf = number => {
  const found = state.issues.find(each => String(each.number) === String(number))
  if (found === undefined) {
    process.stderr.write(`GraphQL: Could not resolve to an issue with the number of ${number}.\n`)
    save()
    process.exit(1)
  }
  return found
}
const emit = value => process.stdout.write(`${JSON.stringify(value)}\n`)

const [noun, verb] = args
if (noun === 'issue') {
  const repo = flag('--repo')
  if (repo !== state.repo) {
    process.stderr.write(`GraphQL: Could not resolve to a Repository with the name '${repo}'.\n`)
    save()
    process.exit(1)
  }
  if (verb === 'list') emit(state.issues)
  else if (verb === 'create') {
    state.seq += 1
    const number = 100 + state.seq
    const created = { number, title: flag('--title'), body: flag('--body'), state: 'OPEN', updatedAt: stamp() }
    state.issues.push(created)
    process.stdout.write(`https://github.com/${state.repo}/issues/${number}\n`)
  } else if (verb === 'view') {
    emit(issueOf(args[2]))
  } else if (verb === 'edit') {
    const target = issueOf(args[2])
    const title = flag('--title')
    const body = flag('--body')
    if (title !== undefined) target.title = title
    if (body !== undefined) target.body = body
    target.updatedAt = stamp()
  } else if (verb === 'close' || verb === 'reopen') {
    const target = issueOf(args[2])
    target.state = verb === 'close' ? 'CLOSED' : 'OPEN'
    target.updatedAt = stamp()
  } else {
    process.stderr.write(`unknown issue verb ${verb}\n`)
    save()
    process.exit(1)
  }
} else if (noun === 'api') {
  const [pathPart, query = ''] = (args.find(each => each.startsWith('repos/')) ?? '').split('?')
  const rest = pathPart.replace(/^repos\//u, '').split('/')
  const repo = `${rest[0]}/${rest[1]}`
  const kind = rest[2]
  const number = rest[3]
  if (repo !== state.repo) {
    process.stderr.write(`gh: Not Found (HTTP 404)\n`)
    save()
    process.exit(1)
  }
  if (kind !== 'milestones') {
    process.stderr.write(`gh: unsupported endpoint ${pathPart}\n`)
    save()
    process.exit(1)
  }
  const patch = flag('-X') === 'PATCH'
  const post = flag('-X') === 'POST'
  const fields = args.flatMap((each, index) => (each === '-f' ? [args[index + 1]] : []))
  if (post) {
    state.seq += 1
    const created = { number: 10 + state.seq, title: '', state: 'open', updated_at: stamp() }
    for (const field of fields) {
      const [key, ...value] = field.split('=')
      if (key === 'title') created.title = value.join('=')
      if (key === 'state') created.state = value.join('=')
    }
    state.milestones.push(created)
    emit(created)
  } else if (patch) {
    const target = state.milestones.find(each => String(each.number) === String(number))
    if (target === undefined) {
      process.stderr.write(`gh: Not Found (HTTP 404)\n`)
      save()
      process.exit(1)
    }
    for (const field of fields) {
      const [key, ...value] = field.split('=')
      if (key === 'title') target.title = value.join('=')
      if (key === 'state') target.state = value.join('=')
    }
    target.updated_at = stamp()
    emit(target)
  } else if (number !== undefined) {
    const target = state.milestones.find(each => String(each.number) === String(number))
    if (target === undefined) {
      process.stderr.write(`gh: Not Found (HTTP 404)\n`)
      save()
      process.exit(1)
    }
    emit(target)
  } else {
    emit(state.milestones.filter(each => (query.includes('state=all') ? true : each.state === 'open')))
  }
} else {
  process.stderr.write(`unknown command ${noun}\n`)
  save()
  process.exit(1)
}
save()

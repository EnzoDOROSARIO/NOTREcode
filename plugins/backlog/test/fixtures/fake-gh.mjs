// A stand-in for the GitHub CLI: answers the `gh issue list|comment|close|reopen` calls the backlog's github tracker
// makes, from a JSON state file the test owns, and records every call there. No real `gh` runs in tests (it would touch
// the user's GitHub account). This child script needs file state, so it reads the `fs` built-in at run time.
//
// argv: --state <file> <gh args…>
// state: { repo, seq, issues: [{ number, title, body, state, labels: [{ name }], updatedAt, url, comments: [...] }], calls: [[...args]] }
const fs = process.getBuiltinModule('fs')
const argv = process.argv.slice(2)
const stateFile = argv[1]
const args = argv.slice(2)
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
state.calls.push(args)
const flag = name => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state, null, 2))
const stamp = () => {
  state.seq += 1
  return new Date(Date.UTC(2026, 0, 1, 0, 0, state.seq)).toISOString()
}
const issue = () => {
  const found = state.issues.find(each => String(each.number) === args[2])
  if (found === undefined) {
    process.stderr.write(`GraphQL: Could not resolve to an issue with the number of ${args[2]}.\n`)
    save()
    process.exit(1)
  }
  return found
}
const comment = (target, body) => {
  state.seq += 1
  const id = 1000 + state.seq
  const url = `${target.url}#issuecomment-${id}`
  target.comments.push({ id: `IC_${id}`, author: { login: 'notrecode-bot' }, body, createdAt: stamp(), url })
  target.updatedAt = stamp()
  return url
}

const [noun, verb] = args
if (noun !== 'issue') {
  process.stderr.write(`unknown command ${noun}\n`)
  process.exit(1)
}
if (flag('--repo') !== state.repo) {
  process.stderr.write(`GraphQL: Could not resolve to a Repository with the name '${flag('--repo')}'.\n`)
  save()
  process.exit(1)
}
if (verb === 'list') {
  const labels = args.flatMap((arg, index) => (arg === '--label' ? [args[index + 1]] : []))
  const issues = state.issues.filter(each => labels.every(label => each.labels.some(item => item.name === label)))
  process.stdout.write(JSON.stringify(issues))
} else if (verb === 'comment') {
  process.stdout.write(`${comment(issue(), flag('--body'))}\n`)
} else if (verb === 'close' || verb === 'reopen') {
  const target = issue()
  target.state = verb === 'close' ? 'CLOSED' : 'OPEN'
  const note = flag('--comment')
  if (note !== undefined) comment(target, note)
  target.updatedAt = stamp()
} else {
  process.stderr.write(`unknown verb ${verb}\n`)
  save()
  process.exit(1)
}
save()

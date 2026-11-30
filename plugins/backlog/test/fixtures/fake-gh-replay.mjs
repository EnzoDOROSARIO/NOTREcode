// A stand-in for the GitHub CLI that replays a recorded conversation instead of inventing one: `issue list` prints the
// recorded `gh issue list` document cut down to the `--json` fields the caller asked for (as gh does), `issue comment`
// prints the recorded comment URL, and `close`/`reopen` flip the state of that one issue in the recording copy (as gh
// would). Every call is appended to `calls.jsonl` in the recording directory, so a test can assert what was pushed. The
// recording directory is a temp copy: the repository's fixture is never written. No real `gh` runs in tests (it would
// touch a GitHub account).
//
// argv: --recorded <dir> <gh args…>
// files in <dir>: issue-list.json (verbatim `gh issue list` output), issue-comment.txt (verbatim `gh issue comment`
// output: the issue's URL ending in `#issuecomment-<id>`), calls.jsonl (written).
const fs = process.getBuiltinModule('fs')
const argv = process.argv.slice(2)
const directory = argv[1]
const args = argv.slice(2)
fs.appendFileSync(`${directory}/calls.jsonl`, `${JSON.stringify(args)}\n`)

const read = name => fs.readFileSync(`${directory}/${name}`, 'utf8')
const write = (name, text) => fs.writeFileSync(`${directory}/${name}`, text)
const flag = name => {
  const index = args.indexOf(name)
  return index < 0 ? undefined : args[index + 1]
}
const fail = message => {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

const [noun, verb] = args
if (noun !== 'issue') fail(`unknown command ${noun}`)
if (verb === 'list') {
  const fields = flag('--json')?.split(',')
  const issues = JSON.parse(read('issue-list.json'))
  // gh answers with the requested fields and nothing else, so a renamed field is missing here too.
  const projected =
    fields === undefined ? issues : issues.map(issue => Object.fromEntries(fields.filter(field => field in issue).map(field => [field, issue[field]])))
  process.stdout.write(JSON.stringify(projected))
} else if (verb === 'comment') process.stdout.write(read('issue-comment.txt'))
else if (verb === 'close' || verb === 'reopen') {
  const issues = JSON.parse(read('issue-list.json'))
  const target = issues.find(issue => String(issue.number) === args[2])
  if (target === undefined) fail(`GraphQL: Could not resolve to an issue with the number of ${args[2]}.`)
  target.state = verb === 'close' ? 'CLOSED' : 'OPEN'
  write('issue-list.json', JSON.stringify(issues, null, 2))
} else fail(`unknown verb ${verb}`)

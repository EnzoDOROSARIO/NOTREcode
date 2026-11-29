import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { circleProblems, circleWorkflow, circleWorkflowFile, sourceWorkflowFile } from './generate.ts'

class CircleWorkflowFailed extends Schema.TaggedError<CircleWorkflowFailed>()('CircleWorkflowFailed', { message: Schema.String }) {}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const root = args.find(arg => arg !== '--check') ?? path.resolve(import.meta.dirname, '../..')
  const generated = circleWorkflow(yield* fs.readFileString(path.join(root, sourceWorkflowFile)))
  const actionsDir = path.join(root, '.github/actions')
  const actions = (yield* fs.exists(actionsDir)) ? yield* fs.readDirectory(actionsDir) : []
  const actionProblems = yield* Effect.forEach(actions, name =>
    Effect.gen(function* () {
      const file = `.github/actions/${name}/action.yml`
      if (!(yield* fs.exists(path.join(root, file)))) return []
      return circleProblems({ file, text: yield* fs.readFileString(path.join(root, file)) })
    }),
  )
  const problems = [...generated.problems, ...actionProblems.flat()]
  if (problems.length > 0)
    return yield* new CircleWorkflowFailed({
      message: `CircleCI would reject this workflow:\n${problems.join('\n')}\nChange ${sourceWorkflowFile} so CircleCI accepts it (plans/work/ci-providers.md, section 5).`,
    })
  const file = path.join(root, circleWorkflowFile)
  if (!args.includes('--check')) {
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    return yield* fs.writeFileString(file, generated.text)
  }
  const current = (yield* fs.exists(file)) ? yield* fs.readFileString(file) : ''
  if (current !== generated.text)
    return yield* new CircleWorkflowFailed({ message: `${circleWorkflowFile} is stale; run node --run regen -- --only ci-circleci.` })
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)

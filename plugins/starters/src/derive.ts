import type { StarterTask } from './contracts.ts'
import type { ProjectFacts } from './facts.ts'
import { TextKit } from '@notrecode/runtime-contracts/text'

/**
 * Which three tasks an empty thread offers, from the project's own facts (VISION §2.14). The order is the ranking: a
 * task that names something broken or unfinished beats one that names a command, which beats an introduction, which
 * beats a project-wide suggestion. Exactly three come back whenever the project is readable, so the empty page always
 * has the same shape; nothing here touches the filesystem or sends anything.
 */

const maxTasks = 3

const oneLine = (text: string) => text.replace(/\s+/gu, ' ').trim()

/** How a person runs a script: their package manager when the project names one, the script's own command otherwise. */
const scriptCommand = (facts: ProjectFacts, script: string) => {
  const declared = facts.scripts.find(candidate => candidate.name === script)
  if (facts.packageManager === null) return declared?.command ?? script
  return `${facts.packageManager} run ${script}`
}

const baseName = (path: string) => path.split('/').at(-1) ?? path

/** A script whose run reports what is wrong with the project. */
const verifyScripts = ['typecheck', 'check', 'lint', 'test:unit', 'verify'] as const

const verifyScript = (facts: ProjectFacts): string | null => verifyScripts.find(name => facts.scripts.some(script => script.name === name)) ?? null

const testTask = (facts: ProjectFacts): StarterTask | null => {
  if (facts.testScript === null) return null
  const named = facts.testScript === 'test' ? 'the test suite' : `the ${facts.testScript} suite`
  return {
    id: 'run-tests',
    title: TextKit.clip({ text: `Run ${named.toLowerCase()}`, max: 60 }),
    prompt: `Run \`${scriptCommand(facts, facts.testScript)}\` in ${facts.name} and fix the first failure it reports: the smallest change that makes it pass, then run it again. If a failure is not this change's to fix, say which and why instead of guessing.`,
    source: 'tests',
  }
}

const todoTask = (facts: ProjectFacts): StarterTask | null => {
  const todo = facts.todos[0]
  if (todo === undefined) return null
  return {
    id: `todo-${todo.path}:${todo.line}`,
    title: TextKit.clip({ text: `Finish the TODO in ${baseName(todo.path)}`, max: 60 }),
    prompt: `Work the TODO at ${todo.path}:${todo.line} — "${TextKit.clip({ text: oneLine(todo.text), max: 160 })}" — with the smallest change that closes it, then run the checks that cover ${todo.path}.`,
    source: 'todos',
  }
}

const verifyTask = (facts: ProjectFacts): StarterTask | null => {
  const script = verifyScript(facts)
  if (script === null || script === facts.testScript) return null
  return {
    id: `run-${script.replaceAll(':', '-')}`,
    title: TextKit.clip({ text: `Run ${script}`, max: 60 }),
    prompt: `Run \`${scriptCommand(facts, script)}\` in ${facts.name} and fix what it reports, one finding at a time, re-running until it passes.`,
    source: 'scripts',
  }
}

const readmeTask = (facts: ProjectFacts): StarterTask | null => {
  if (facts.readme === null) return null
  const about = facts.readme.title === '' ? facts.name : `${facts.name} ("${TextKit.clip({ text: oneLine(facts.readme.title), max: 80 })}")`
  return {
    id: 'explain-project',
    title: 'Explain this project',
    prompt: `Read ${facts.readme.path} and the repository instructions, then explain in plain words what ${about} is for, how to run it, and where someone new should start. Do not change any file.`,
    source: 'readme',
  }
}

const missingTestTask = (facts: ProjectFacts): StarterTask | null => {
  if (facts.testFiles === 0 || facts.testScript !== null) return null
  return {
    id: 'add-a-test',
    title: 'Add a missing test',
    prompt: `Pick one behavior in ${facts.name} that no test covers, write a test that fails before your change and passes after, and keep the change to that behavior.`,
    source: 'tests',
  }
}

const bugTask = (facts: ProjectFacts): StarterTask => ({
  id: 'fix-one-bug',
  title: 'Fix one real bug',
  prompt: `Find the smallest real defect in ${facts.name}, write a test that fails before the fix and passes after, and change only what the fix needs.`,
  source: 'project',
})

const orientTask = (facts: ProjectFacts): StarterTask => ({
  id: 'map-the-project',
  title: 'Map the project',
  prompt: `Read ${facts.name}'s README, its instructions and its manifest, then name the three files a change here most likely touches and why. Do not change any file.`,
  source: 'project',
})

const verifyDocTask = (facts: ProjectFacts): StarterTask => ({
  id: 'document-verification',
  title: 'Write how to verify a change',
  prompt: `Update ${facts.name}'s README with the commands that run and verify it, using only commands the repository actually declares. Do not invent steps.`,
  source: 'project',
})

/** Three tasks, ranked, without duplicates: the shape the empty page and the terminal both draw. */
export const deriveStarters = (facts: ProjectFacts): ReadonlyArray<StarterTask> => {
  const ranked = [
    testTask(facts),
    todoTask(facts),
    readmeTask(facts),
    verifyTask(facts),
    missingTestTask(facts),
    orientTask(facts),
    bugTask(facts),
    verifyDocTask(facts),
  ].filter((task): task is StarterTask => task !== null)
  const seen = new Set<string>()
  const tasks: Array<StarterTask> = []
  for (const task of ranked) {
    if (seen.has(task.id)) continue
    seen.add(task.id)
    tasks.push(task)
    if (tasks.length === maxTasks) break
  }
  return tasks
}

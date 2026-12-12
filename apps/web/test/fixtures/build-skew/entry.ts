import { Effect, Stream } from 'effect'
import { BuildSkew } from '../../../src/web/build-skew.ts'

/** A page built twice (`define` names the build): its one lazy view goes through the shell's own recovery. */
declare const BUILD: string

BuildSkew.watchPreloadErrors()
const shown = (id: string, text: string) => {
  const element = document.getElementById(id)
  if (element !== null) element.textContent = text
}
shown('build', `build ${BUILD}`)
const load = Effect.tryPromise(() => import('./view.ts'))
const opened = load.pipe(
  Effect.catch(error => Effect.flatMap(BuildSkew.recoverLoad(), outcome => (outcome === 'reloading' ? Effect.never : Effect.mapError(load, () => error)))),
  Effect.match({ onSuccess: module => module.view, onFailure: error => `failed ${String(error.cause)}` }),
)
document.getElementById('open')?.addEventListener('click', () => {
  Effect.runFork(Effect.flatMap(opened, text => Effect.sync(() => shown('view', text))))
})

// The shell offers the reload once the served build differs (`BuildSkew.updates`) and the person presses it; the test
// counts the offers, then presses Reload the way the shell's card does (`location.reload`).
let offered = 0
Effect.runFork(Stream.runForEach(BuildSkew.updates, () => Effect.sync(() => shown('updates', String((offered += 1))))))

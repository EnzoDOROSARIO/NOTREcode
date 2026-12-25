import { Effect, Stream } from 'effect'
import { BuildSkew } from '../../../src/web/build-skew.ts'

/**
 * A served page whose server keeps refusing its contracts (`build-skew.ts`): the fixture counts the reload offers and
 * asks for one per click, the way a held watch or a new panel asks again after the person put the bar off.
 */
const counter = document.getElementById('updates')
let offers = 0
Effect.runFork(
  Stream.runForEach(BuildSkew.updates, () =>
    Effect.sync(() => {
      offers += 1
      if (counter !== null) counter.textContent = String(offers)
    }),
  ),
)
document.getElementById('drift')?.addEventListener('click', () => Effect.runFork(BuildSkew.contractDrift('threads.watch')))

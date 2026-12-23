import type { TuiFeatureSpec } from '@notrecode/cli-plugin/tui'
import { cardText } from '../card-text.ts'

/** The `./tui/card` module `notrecode.tui` declares: a terminal draws no card, so it reads a NOTREui program as text. */
const cardFeature: TuiFeatureSpec = {
  id: 'notreui',
  comment: { markdown: cardText },
}

export default cardFeature

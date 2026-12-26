import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { CommandLines } from '@notrecode/web-plugin/command-line'
import { PanelParts } from '@notrecode/web-plugin/panel'
import { Option, Schema } from 'effect'
import type { PullRequestRow } from '../repository-pull-request-contracts.ts'

/**
 * What the pull request tab and detail panel share: a read's refusal in the operation's own words with the copy
 * button, the problem shape a failed read shows, the forge link's words and the one phrasing of a pull request's
 * review state and checks.
 */

const PullRequestRefusal = Schema.Struct({ message: Schema.String, hint: Schema.String })
type PullRequestRefusal = typeof PullRequestRefusal.Type

const Problem = Schema.Struct({ message: Schema.String, hint: Schema.String })

/** What the review decision says, never whose review is missing (`REVIEW_REQUIRED` names no person). */
const reviewNote = (row: PullRequestRow): string => {
  if (row.reviewDecision === 'REVIEW_REQUIRED') return ', review required'
  if (row.reviewDecision === 'CHANGES_REQUESTED') return ', changes requested'
  if (row.reviewDecision === 'APPROVED') return ', approved'
  return ''
}

const styles = {
  refusal: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.75,
    paddingBlock: 1,
    paddingInline: 1.25,
    borderRadius: 'md',
    backgroundColor: 'danger-subtle',
    minWidth: 0,
  }),
  message: css.class({ margin: 0, color: 'fg', fontSize: 'sm', overflowWrap: 'anywhere' }),
  row: css.class({ display: 'flex', alignItems: 'flex-start', gap: 1, minWidth: 0 }),
  hint: css.class({
    margin: 0,
    flex: '1 1 0',
    minWidth: 0,
    fontFamily: 'mono',
    fontSize: 'xs',
    lineHeight: 'code',
    color: 'fg-muted',
    overflowWrap: 'anywhere',
  }),
  copy: css.class({
    display: 'inline-flex',
    flex: 'none',
    phone: { '& button': { minWidth: '44px', minHeight: '44px' } },
    touch: { '& button': { minWidth: '44px', minHeight: '44px' } },
  }),
}

/** The refusal decoder, checks line, forge link label and refusal block the two pull request views share. */
export class PullRequestUi {
  /** Why one read failed, in the page's words, with the next step when the operation named one. */
  static readonly Problem = Problem

  /** The refusal shape an operation answers, or none when the failure is something else. */
  static readonly refusalOf = (error: unknown): Option.Option<PullRequestRefusal> => Schema.decodeUnknownOption(PullRequestRefusal)(error)

  /** The checks rollup and the review state in one line; unknown is said, never read as none. */
  static readonly checksText = (row: PullRequestRow): string => {
    const note = reviewNote(row)
    if (row.checks === 'passing') return `Checks pass${note}`
    if (row.checks === 'failing')
      return `${row.failingChecks.length > 0 ? `${row.failingChecks.length} failing check${row.failingChecks.length === 1 ? '' : 's'}: ${row.failingChecks.join(', ')}` : 'Checks failing'}${note}`
    if (row.checks === 'pending') return `Checks running${note}`
    if (row.checks === 'none') return `No checks${note}`

    return `Checks unknown${note}`
  }

  /** The forge link's words, named by the pull request URL's own host, else its forge without a host to name. */
  static readonly forgeLinkLabel = (url: string): string => {
    try {
      const host = new URL(url).hostname
      return host === '' ? 'Open on its forge' : `Open on ${host}`
    } catch {
      return 'Open on its forge'
    }
  }

  static readonly refusalView = <M>(h: Html.H<M>, refusal: PullRequestRefusal) =>
    h.div
      .attr('data-pull-request-refusal', '')
      .attr('role', 'alert')
      .class(styles.refusal)
      .children(
        h.p.attr('data-pull-request-refusal-message', '').class(styles.message).children(PanelParts.inlineCode(h, refusal.message)),
        h.div
          .class(styles.row)
          .children(
            h.p.attr('data-pull-request-hint', '').class(styles.hint).children(PanelParts.inlineCode(h, refusal.hint)),
            h.span.attr('data-pull-request-copy', '').class(styles.copy).children(CommandLines.copyButton(h, refusal.hint)),
          ),
      )
}

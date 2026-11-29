import { css } from '@maocode/design/css'
import { CatalogView, type ViewElement } from '@maocode/discover-ui/view'

/**
 * The last row of the account picker: the provider this machine does not know yet. A provider is a plugin — the adapter
 * for one CLI (its arguments, its stdout lines, its session ids) — so the row explains that in a sentence and names the
 * one command that writes such a plugin. It starts nothing itself: `plugins.create` is a mutation, so it runs only when
 * the reader (or the agent they asked) runs the command.
 */

/** The command the row names: the account picker's whole answer, in the same words the CLI and the TUI use. */
const providerScaffoldCommand = (name = 'my-provider') => `mao plugins create ${name} --template provider`

const styles = {
  panel: css.class({ display: 'flex', flexDirection: 'column', gap: 1.5, paddingBlock: 2, paddingInline: 2, borderRadius: 'lg', backgroundColor: 'bg-muted' }),
  title: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'semibold', color: 'fg' }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  command: css.class({
    margin: 0,
    paddingBlock: 1,
    paddingInline: 1.5,
    borderRadius: 'md',
    backgroundColor: 'bg-code',
    color: 'fg',
    fontSize: 'sm',
    overflowX: 'auto',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
  }),
}

/** One row a reader can reach with a thumb: the explanation, then the exact command, then what it will do. */
export const providerMissingRow = (): ViewElement =>
  CatalogView.el('section', { className: styles.panel, attributes: { 'aria-label': "my provider isn't listed", 'data-row': 'provider-missing' } }, [
    CatalogView.el('h2', { className: styles.title, children: ["My provider isn't listed"] }),
    CatalogView.el('p', {
      className: styles.note,
      children: [
        'A provider is a plugin: a small adapter that tells maocode how to run one CLI — the arguments a turn passes, ' +
          'the lines it prints back, the session id it resumes. Writing one is a command, not a form.',
      ],
    }),
    CatalogView.el('p', { className: styles.command, attributes: { 'data-command': 'plugins.create' }, children: [providerScaffoldCommand()] }),
    CatalogView.el('p', {
      className: styles.note,
      children: [
        'Nothing is created until you run it. It writes the adapter, the plugin that registers it and a test that proves ' +
          'the adapter, then runs that test; replace my-provider with your CLI to pick the ids.',
      ],
    }),
  ])

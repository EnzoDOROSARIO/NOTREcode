import { type Component, UiSchema } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { Schema } from 'effect'
import type { KernelClient } from './client.ts'
import { HintActions } from './hint-actions.ts'
import { pagePart } from './page-part.ts'
import { pageOperationForm } from './page-sources.ts'

/**
 * The palette's form for one operation's input (golden rule 15), for any view that asks a person for a call's input: the
 * same fields, pickers (a thread is picked, never typed as an id) and controls as the palette's `>` form, drawn from the
 * operation's input Schema. The shell names the component once at boot (`pageOperationForm`, `page-sources.ts`), so a
 * plugin's view draws it without importing the shell. It runs nothing: it tells its view the input it stands for.
 */

export const OperationFormProps = Schema.Struct({
  /** The exposed operation whose input the form asks; `''` draws nothing. */
  operation: Schema.String,
})
export type OperationFormProps = typeof OperationFormProps.Type

/** What the form tells its view after every edit: the input it stands for so far, or why a field cannot be read. */
export const OperationFormEvents = UiSchema.TaggedEnum({ Changed: { input: Schema.Json, error: Schema.String } })
type OperationFormChanged = typeof OperationFormEvents.Type

export type OperationFormComponent = Component.Mountable<OperationFormProps, OperationFormChanged, KernelClient, never>

/** The lazy child itself, which a scene names to stand in for the form's events. */
export const OperationFormChild = pagePart('OperationForm', () => pageOperationForm.load(), { saysFailure: true })

/** The form for `operation`'s input; `key` keeps two views' forms apart, and a new operation draws a new form. */
export const operationForm = <Msg>(
  h: Html.H<Msg>,
  options: { readonly operation: string; readonly key: string; readonly changed: (changed: { readonly input: Schema.Json; readonly error: string }) => Msg },
) =>
  h.div
    .key(`${options.key}-${options.operation}`)
    .attr('data-operation-form', options.operation)
    .children(
      OperationFormChild(h, {
        key: `${options.key}-${options.operation}`,
        props: { operation: options.operation },
        onEmit: event => options.changed(event),
        fallback: result => (result._tag === 'Failure' ? h.span.attr('role', 'status').children('The form could not load. ', HintActions.retry(h)) : h.span),
      }),
    )

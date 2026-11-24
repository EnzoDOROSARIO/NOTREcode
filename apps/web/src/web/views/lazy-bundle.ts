import type { AnyMessage, Bundle, BundleShape, Helper, ResourceEntries } from 'foldkit-bundle'

/**
 * `Bundle.lazy`'s result as the plain Bundle it is. `withChild` takes an `AnyBundle`, which a `Bundle.Lazy` only
 * satisfies structurally, and under `exactOptionalPropertyTypes` that check fails on `at`'s optional `onOut`; the
 * `Bundle` interface itself is compared by its type arguments, which `any` accepts.
 */
export const placeable = <
  Name extends string,
  Args,
  Model,
  Message extends AnyMessage,
  OutMessage,
  R,
  S,
  ViewInputs,
  Resources extends ResourceEntries<Model, Message>,
  Helpers extends Readonly<Record<string, Helper<Model, Message, OutMessage, R>>>,
>(
  lazy: Bundle.Lazy<Name, Args, Model, Message, OutMessage, R, S, ViewInputs, Resources, Helpers>,
): BundleShape<Name, Args, Model, Message, OutMessage, R, S, ViewInputs, Resources, Helpers> => lazy

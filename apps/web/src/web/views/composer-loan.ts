import { PluginComposer } from '@notrecode/web-plugin/composer'
import { Effect, Stream } from 'effect'
import { composerRequest } from '@notrecode/web-plugin/composer-requests'

/**
 * The thread composer, lent to every plugin island (`@notrecode/web-plugin/composer`): the field's element and its `@` and
 * `/` list load with the first lent field drawn, in the chunks the thread composer already uses.
 */
export const lendComposer = () =>
  PluginComposer.lend({
    complete: element =>
      Stream.unwrap(
        Effect.promise(() => Promise.all([import('@notrecode/threads/web/composer-editor'), import('@notrecode/threads/web/mention-composer')])).pipe(
          Effect.map(([editor, mentions]) => {
            editor.defineComposerEditor()
            return mentions.compose({ element })
          }),
        ),
      ),
    browse: menuId => composerRequest({ _tag: 'OpenCommands', menuId }),
  })

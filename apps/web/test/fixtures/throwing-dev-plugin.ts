/**
 * A dev plugin that must never load: `MAOCODE_WEB_PLUGINS` names it, `MAOCODE_SAFE` is set, so the dev host drops the
 * list before importing anything. Its body throws on evaluation, which is only observable if something loads it.
 */
throw new Error('a dev plugin must never load under MAOCODE_SAFE')

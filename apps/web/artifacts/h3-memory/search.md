# Memory: search answers follow the query asked

Memory keeps the query it waits on (`asked`) apart from the query its displayed hits answer (`answered`). `search`
names the words it searched, so an answer for words the panel no longer waits on changes nothing; a failure names its
query too (`SearchFailed`) and is dropped the same way. Typing clears the old answer without running a search, a blank
Back clears the answer and returns to the newest notes, and a row labels the search in flight (`[data-memory-searching]`)
rather than the previous answer. The empty line is labeled with the answered query, never the words typed after it.

## Proof

`apps/web/test/h3-memory-search-result.effect.test.ts` — two cases, no mocks:

1. typing after an empty answer: alpha searched and answered empty, beta typed, and `No note matches beta.` is absent;
2. a blank Back while alpha is in flight: the late alpha answer draws neither the search list nor the empty line, and the
   newest notes stay.

Red on the previous revision: `Searched` carried no query and the empty line used the typed words, so the first case
found `No note matches beta.`; a blank Back cleared `hits` but the late alpha answer set them again, so the second case
found `[data-search-list]`. Both pass after the change.

## Captures

No browser captures: this work order runs on the owner's interactive Mac and prohibits browsers and builds.

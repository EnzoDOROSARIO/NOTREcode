# How long one search holds the server

SQLite answers a statement in one go, and the server does nothing else meanwhile. On 2026-12-25 one `threads.search` on the
owner's server held it for 4.1 s: one statement, 0.25 s of processor time and about 16,000 waits for the disk. The search
now asks in pieces (`plugins/threads/src/search-reads.ts`), and other work runs between two of them.

```sh
node verification/bench/thread-search/search.ts --file <scratch.db> --words <en.txt,fr.txt> [--entries 300000] [--answers <out.json>]
```

The words come from lists of ordinary English and French words with how often each is used (one `word count` per line), so
the common beginnings are as common as in real text. These runs used `en_50k.txt` and `fr_50k.txt` (2018) of github.com/hermitdave/FrequencyWords.

## Numbers

2026-12-25, three runs per query, the same script and the same made-up database on both revisions, both hosts in use by
others. "Held" is the longest stretch in which nothing else ran, the worst of three. "Reads" counts what the first run asked
the system for; that number does not depend on the disk's speed or the load.

67,000 messages, about the owner's size, with the index:

| query                   | held on m1, ms | held on cachyos, ms | answer on cachyos, ms | reads on cachyos |
| ----------------------- | -------------- | ------------------- | --------------------- | ---------------- |
| `you`                   | 61 → 15        | 98 → 23             | 88 → 54               | 8,938 → 1,082    |
| `the`                   | 57 → 13        | 85 → 20             | 86 → 59               | 8,949 → 1,089    |
| `con`                   | 68 → 8         | 71 → 11             | 76 → 44               | 9,524 → 966      |
| `s`                     | 110 → 5        | 178 → 7             | 164 → 45              | 9,264 → 921      |
| `house`                 | 39 → 5         | 28 → 3              | 36 → 224              | 3,965 → 988      |
| `house garden window`   | 36 → 3         | 37 → 2              | 47 → 172              | 4,690 → 1,033    |
| a sentence of 11 words  | 73 → 15        | 120 → 19            | 118 → 107             | 9,087 → 1,368    |
| `xylophone` (rare)      | 1 → 1          | 1 → 2               | 1 → 3                 | 71 → 73          |
| `the house`, one thread | 26 → 12        | 51 → 20             | 48 → 85               | 401 → 888        |
| `s`, one thread         | 189 → 12       | 248 → 9             | 245 → 50              | 1,190 → 645      |

The table's runs had a load of 27 on m1 (10 cores) and 3 on cachyos (12 cores). A second run of the new code on m1 at a load
of 55 held 54 ms once, for `you`; everything else stayed at 28 ms or less. cachyos again held 23 ms at most.

300,000 messages, 4.5 times the owner's: the worst was 1,639 ms on m1 and 1,028 ms on cachyos. Two runs of the new code: at most
56 ms on m1 (`the`) and 67 ms on cachyos, where `the`, `you, are-you`, the sentence and `the house` in one thread are over
50 ms. The first statement for `the` alone takes about 37 ms there, because each page collects every word that begins with
`the` again. So the 50 ms hold at the owner's size, and stop holding for the commonest words on a slower processor somewhere
between the two sizes.

What got slower: the answer to a word of middling frequency (`house`), which now looks at each thread in a statement of its
own, and, while the index is still being built, a rare word (`xylophone` at 67,000 messages: 116 → 783 ms on cachyos).

## Not shown here

- The 4.1 s themselves: they came from a cold disk, and neither host was made cold. The reads stand in for them.
- The answers are compared by `plugins/threads/test/search-pieces.test.ts` against the one statement used before. In these
  runs they were equal, order included, for every query of three letters and more, at both sizes and on both hosts.

# Why the app is unusable on a busy Mac, and what to change (2026-12-25)

Asks y842dsy5, fv1g7y3d, ctrwe71x.

## The three questions

**Why is this app unusable on a busy Mac while other tabs and apps are fine?**
One thread of our server does everything, and while it reads the database from disk nobody else gets an answer: in a trial on a busy Mac one large read made small answers wait 6.8 s, while a small program beside it never waited more than about 0.05 s.
So the busy Mac makes the stops longer, but the stops are ours.

**Do the database, its tables or its search need changing?**
The database no, the reads yes: from memory the same large read takes 3.9 s in SQLite today, 0.7 s in Postgres, 0.4 s in DuckDB and 0.003 s in SQLite with a fitting index.
Full-text search is already in use, and a different search would not remove these stops.

**Do we need several threads, or something like Elixir?**
Elixir no: everything would be written again, and its SQLite driver also hands each read to a helper thread.
A small part of the first, yes: reading less comes first, but we expect it not to be enough alone, so the reads that must stay long move to one separate reader process.

## Recommendation

1. **Read less**, the largest read first. Only this makes the large answer itself faster. Next: the inbox counts and badges, `runs.list`, and messages by author.
2. **One reader process, on by default**, for reads that must be long and for large pages that come from disk. It needs two lanes, so a page never waits behind a long list, and it must try again when the file is locked at open. It exists for traces only and is not live.
3. **Handle what agents print more lightly.** This is new: 41 % of the stops on the calm server were not the database but mostly reading and storing agents' output. It comes from 22 minutes of one night, so it is measured again first (^dbkpr7n4).
4. **Keep the server above its agents and builds.** On a Mac, a lower `nice` for the busy programs made no difference that shows; macOS's own `utility` class did ([numbers](#what-a-priority-does-on-a-mac)). What that class costs the builds is not known yet (^dbqsc5w3).
5. **Keep SQLite, Node and one server.** After that, look at writes: one commit held the server for 6.9 s.

No step needs another database or runtime, so nothing here waits for the owner's yes.

**What would prove this wrong**, counted over a full working day. The limit is 1 s of standing still per minute, or one stop of more than 250 ms:

- Below the limit after step 1 alone: the reader process is not needed.
- Still above it after steps 1 and 2: reading was not the main cause, and the search moves to writes, our own code and the Mac itself.

**Today's value**, from the server's own record (stops of 250 ms or more; the night from 01:26 to 01:48, then the day of 25 December from 10:07 to 19:00):

| Moment                                            | Stands still per minute       | Longest stop | Reads / other work                                   |
| ------------------------------------------------- | ----------------------------- | ------------ | ---------------------------------------------------- |
| First 2 minutes after a start                     | 9.8 s                         | 2.04 s       | 49 % / 37 %, rest unnamed                            |
| The next 19 minutes, load 4-15                    | 0.61 s (worst minute 1.4)     | 0.72 s       | 56 % / 41 %, writes 3 %                              |
| Day, 10:07 to 19:00                               | 0.54 s                        | 43.1 s       | 24 % / 50 %, log copy 10 %, writes 5 %, rest unnamed |
| **Busy hour, 17:00 to 18:00, load 22 (up to 32)** | **2.2 s (worst minute 16.4)** | **4.1 s**    | 22 % / 55 %, log copy 7 %, writes 7 %, rest unnamed  |
| Calm hours, 13:00 to 17:00                        | 0.06 s                        | 5.2 s        | -                                                    |

Only stops of 250 ms or more are counted, so the true time per minute is higher.

**What the busy hour says.** Both limits are missed, and reading less was not enough. A reader process would not be enough either: take every read away and the busy hour still stands still for about 1.7 s per minute. The largest single name there is our own code that builds the cards beside a thread (`ui.contextCards`, 24 s of 133 s). The processor worked for only 29 s of those 133 s; the rest was waiting, for the disk or for a turn on a full machine. The server still ran at lowered priority until 17:46, and the load fell soon after, so this day cannot say how much the priority did.

The two longest stops of the day, 43.1 s and 18.5 s, came at 11:17 and 11:18. The first was one reading of the machine's state (`host sample`), not the database; what held the second has no name.

## What the trial says

Made-up data, 2.8 GB, on a second Mac at load 12-33. Longest wait of a small answer while one large read runs from disk, middle and range:

| How the large read runs                    | First trial, 4 rounds | Second trial, 5 rounds | The large read itself |
| ------------------------------------------ | --------------------- | ---------------------- | --------------------- |
| today, on the main thread                  | 6.8 s (4.4-11.5)      | 4.4 s (4.1-4.7)        | 4.4-5.3 s             |
| on the main thread in steps of about 10 ms | -                     | 34 ms (30-45)          | 4.4 s                 |
| on a worker thread                         | 9 ms (7-36)           | 7 ms (7-15)            | 3.8-4.2 s             |
| in a separate process                      | 26 ms (14-57)         | 9 ms (6-13)            | 4.2-5.5 s             |
| main thread, with an index                 | 38 ms (30-65)         | 40 ms (29-1,176)       | 0.03 s                |

With no large read at all the wait is 38 ms (30-45), so the last four are as good as nothing running.

A page of 500 long messages from disk is different, because one step can already be slow: main thread 126 ms, steps 97, worker 19, process 22. An ordinary page of 100 messages takes 18-25 ms in every form and can stay where it is.

## Why a small read gets slow on a busy machine

Measured by another helper: one page of 100 messages (830 KB), the bare SQLite statement without a server, on 2 cores of a Linux machine, mean of 40 reads per row. "Busy" is 4 busy programs plus an unknown amount of other work, all in the lowest priority class:

| Page is                           | Total  | Computing | Waiting for a processor | Waiting for the disk |
| --------------------------------- | ------ | --------- | ----------------------- | -------------------- |
| in memory, 2 cores free           | 1.1 ms | 1.0       | 0.1                     | 0                    |
| in memory, busy machine           | 2.2 ms | 0.9       | 1.4                     | 0                    |
| dropped from memory, 2 cores free | 60 ms  | 5         | 10                      | 45                   |
| dropped from memory, busy machine | 376 ms | 9         | 266                     | 101                  |

The work is about 1 ms. It gets slow when the data has left memory and other programs keep the processors busy. Such a page is 206 to 316 separate file reads; the likely reason, not proven, is that the server gives up the processor at each one that waits for the disk and queues for it again. So fewer and smaller reads help twice.

A second run on the same machine read the dropped page six times 40 times, with other work taking 36 to 80 % of the two cores. The mean went from 323 to 1,482 ms. Computing stayed at 12 to 30 ms, and the wait for a processor went from 247 to 1,266 ms: the time follows how busy the machine is, not the read.

This is Linux, not the owner's Mac, and the file was dropped from memory on purpose before each read. How often the live server's data is out of memory is unknown. Whether a higher priority shortens the wait: no result. That machine puts such programs back into the lowest class by itself, so the runs meant to compare two priorities did not.

## Why this app and not the others

| Cause                        | What we know                                                                                                                                               | How sure                                                       |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Reading on the only thread   | 55 % of that thread in the afternoon, 23 % after the first repairs, 3 % later; the Mac was calmer too                                                      | measured, moments not equal                                    |
| Waiting for the disk         | 85-93 % of a long first read                                                                                                                               | a few reads, not a whole day                                   |
| Opening one very long thread | everything waited 6.7-18.3 s                                                                                                                               | measured, since repaired                                       |
| Work the page repeats        | 109 and 144 calls in the first second of a long thread                                                                                                     | two openings                                                   |
| Priority                     | at 00:07 the server ran as low as most agents and builds, Chrome at normal. My restart at 23:07 lowered it, so this does not explain the earlier complaint | read off the Mac; `nice` alone showed no effect on another Mac |
| Memory                       | 37 GB swapped out in 47 h, so database pages may have to be read again                                                                                     | effect not proven                                              |
| Two stops of 6.9 s           | cause open                                                                                                                                                 | unknown                                                        |

The kept traces do not allow exact shares that add up to 100 %.

## Options side by side

| Option                                  | Gain                                                                          | Cost                                             | What can break                                                             |
| --------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------- |
| a. Read less                            | wait 6.8 to 0.04 s, and the answer is there at once                           | small lines, under way                           | each index makes writes a little dearer                                    |
| b1. Long reads in steps                 | wait 4.4 to 0.03 s; real page code: longest stop 91 to 27 ms                  | small                                            | the page itself takes longer (92 to 138 ms); data can change between steps |
| **b2. Reader in a process**             | wait 6.8 to 0.03 s; a hung read can be stopped in 0.04 s (worst 0.4)          | about 90 MB, 1 ms per page                       | may miss its caller's last write; needs a time limit                       |
| b3. Reader on a worker thread           | wait 6.8 to 0.01 s                                                            | less memory                                      | cannot be stopped inside a read: 8-13 s                                    |
| c. Page and agents in two servers       | not measured                                                                  | large                                            | two starts, two versions                                                   |
| d. Elixir                               | none expected for these stops, not tried                                      | everything written again; plugins are JavaScript | everything                                                                 |
| e1. Postgres                            | large read 3.9 to 0.7 s; newest messages the same                             | a service on every machine                       | install, backup, search                                                    |
| e2. DuckDB for counts                   | large read 0.4 s; newest messages 374 ms instead of 0.9                       | a second copy                                    | counts differ                                                              |
| e3. Old messages in their own file      | none for opening a thread (0.8 against 0.9 ms)                                | medium                                           | a write across both files is not safe in a crash                           |
| e4. Turso / libSQL                      | Turso tried: no full-text search, second process refused. libSQL not measured | -                                                | rejected before                                                            |
| f. Fewer builds when the server is late | not measured                                                                  | small, the queue exists                          | builds take longer                                                         |

**Where another database does not help:** a read that asks for too much, one thread that waits for it, the calls the page repeats, and the processors the builds take.

## What a priority does on a Mac

A small web server without a database, 14 programs that only compute beside it, on an M1 Pro (8 fast and 2 slow cores), four rounds of 6 s each, taken in turn. Each number is the time under which 19 of 20 requests stayed: the middle of the four rounds, then the lowest and highest round.

| How the 14 programs were started | Tiny request         | List of 4,000 rows |
| -------------------------------- | -------------------- | ------------------ |
| None                             | 1.4 ms (0.5 to 6.2)  | 24 ms (13 to 32)   |
| Like the server                  | 5.9 ms (4.8 to 13.7) | 33 ms (22 to 60)   |
| `nice`, 10 steps lower           | 6.6 ms (5.7 to 7.6)  | 32 ms (19 to 44)   |
| `utility` class                  | 0.5 ms (0.4 to 1.3)  | 12 ms (10 to 12)   |
| `nice` and `utility`             | 0.7 ms (0.4 to 1.4)  | 12 ms (10 to 13)   |
| `background` class               | 2.0 ms (0.5 to 2.8)  | 19 ms (11 to 34)   |

- **`nice`:** no result; the rounds overlap. **`utility`:** clear; its slowest round is faster than the fastest round of the first two kinds.
- Other people's work ran on that Mac at the same time (load 15 to 48), so the row "None" is not a quiet machine and says nothing about it.
- Only the wait for a processor is measured, not the disk, and not what the class costs a build.

## How far to trust this

- **Council, two rounds.** Round 1: two of four seats. Round 2: three of four (Opus, Astra, Gemini); Flash was at its monthly limit. Asked for the opposite case, all three still said that long reads must leave the main thread, in a process. They differ on large pages: Opus and Gemini send them to the reader, Astra tries steps first. This page follows the two; steps remain the way out when the reader is down.
- **The limits are a choice.** The seats named 1, 2 and 3 s per minute and 200 to 500 ms; this page takes 1 s and 250 ms.
- **The seats were told the server's own record of stops did not exist yet.** It landed that night, so they did not see today's values.
- **Made-up data on another Mac.** The other databases ran on Linux from memory: trust the pattern, not the exact time. One cell of the second trial hung, for a reason not found; the rest ran again with a time limit, none hung.
- **Repairs on main since midnight:** the last message a person wrote is found without reading the thread (241 to 2 ms), and runs of one kind come from an index. The page in steps is not on main.
- **Counted by process.** Other `notre` programs write their stops into the same table: 232 of the 730 that day. Only the server's own seven processes are in the table above. A stop keeps its five costliest names, so a share is a lower bound.
- **Not measured:** stops under 250 ms, the priority on the live Mac, what the `utility` class costs builds, libSQL, Elixir, two servers, fewer builds.

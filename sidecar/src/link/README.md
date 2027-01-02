# DROIDEX Link

Links a user's own PCs. Every link is sealed end to end and passes through the
relay that Remote uses, which can't read it. No PC is in the middle.

**Each PC tells only what its own user linked there, and nobody passes anything on.**

- A **computer** may ask the others to work. A **worker** only does what it is asked.
- A PC is its key. Its address at the relay (`pc-…`) is made from that key.

## The rules

A PC saves only its **own entries** — its **parent** (the one computer it joined
through, if any) and its **children** (up to 32 PCs linked on it) — plus one **page**
per computer among its own entries, and **`off`** (the ids forbidden to control it).

1. **The list** is a PC's own entries plus the pages of the computers among them.
   One step only: a page never holds what came from another page.
2. **Own entries win** over every page for kind and name. This PC ignores itself on
   a page, a PC on two pages is shown once, ids are computed from the key, and taken
   names get a number (own entries first, pages of computers that are `off` last).
3. **Pages (`list.page`):** a PC asks an own computer for its whole page (at most 33
   entries; anything longer is refused unread) and replaces the saved one. Only the
   answer to the newest question to that computer counts. Answers are never kept and
   repeated. A worker gets only computers and is never asked.
4. **Ask me again (`list.refresh` / `list.page`):** a computer sends `list.refresh`
   to its own entries when it comes online, after Add, after Remove, and on every
   new line; a worker asks its parent for `list.page` through the same loop. It is
   confirmed only after the other side fetches and saves the new page and ends the
   lines and commands of whoever left it. Until confirmed, it is repeated with longer
   pauses (starting at 1 minute when the relay says a PC is off, up to 10 minutes),
   and every child checks in with its parent every 10 minutes. Any `list.*` call from
   a PC that is not an own entry is refused as not listed so an old child lets go of
   its parent.
5. **Coming online:** a PC that has ever linked someone goes online at start, even
   with an empty list, so a removed child can still ask. Before taking calls from PCs
   known only from a page, a PC asks its own computers for their pages; an unreachable
   computer keeps its saved page.
6. **Remove:** removing a child drops it from the page, closes its lines (or dials it
   once to tell it if no line is open), stops its commands, and returns `untold` (who
   did not confirm yet, including the child if that dial failed) and `linkedThere`
   (PCs that were on the list only through the removed one and still obey it).
   Removing the parent drops it and its page here. For a PC known only from a page,
   remove it on the computer where it was added.
7. **Thrown out:** only the parent can end this PC's link to it by saying over its
   proven line that this PC is not on its list. The parent and its page go; children
   stay. The same words from others change nothing. A removed PC may join again with
   its key and a new code.
8. **Kind and control:** DROIDEX shows its code as a computer and `npx droidex` as a
   worker, and the user sees which before saying yes; workers never
   control anything. Control is checked on each call: not in `off`, and either an own
   computer or called a computer on the page of an own computer not in `off` itself
   (kind and control come from the same page). `off` stays when a PC leaves. `off`
   refuses new work only: a run that was accepted finishes and delivers its result.
9. **Joining, lines, and calls:** a PC joins only without a parent and not with one
   of its own children; a child that lost the line mid-join may come again, while
   adding an existing child again uses its code up and refuses if the
   kind differs (remove it there first, then add it again). At most 4
   open lines per PC (a new one closes the oldest) and 16 running calls per PC
   (running commands still count after a drop, and a retried call id never runs
   twice). If a call is refused because the other PC restarted or is busy, `mayRetry`
   tells callers whose work may safely be asked for twice, as a run's may.

## The code

A new PC shows a code such as `K7M4-QX9P` (`linkCode.ts`). The user types it on a computer, sees
the name and kind of the new PC there, and says yes once.

1. **The first half is an address** at the relay, `code-k7m4`, where the new PC waits. The relay
   keeps an address for the key that claimed it first, so that key is made from the address itself
   and the next PC can use it again. Anyone can make it: the address proves nothing. If someone is
   there already, the new PC takes another code.
2. **The second half is a password.** The two prove it to each other over the sealed line with
   CPace (`cpace.ts`): the computer sends its share, the new PC its own, the computer its proof.
   Only when that is right does the new PC send its proof, name and kind. Only when that is right
   does the computer send its name, which the new PC shows.
3. **When the user says yes**, the computer sends its ID and a secret that works once. The new PC
   joins with them as rule 9 says, and is in at once. Until then it only waits. If it can't join,
   it says why there.

A code is used up by the first caller who gets the share of the new PC, whatever follows: a wrong
proof, a lost line or a no. After that, after ten minutes, and when the line to the relay is lost,
the new PC shows a new one. Just calling uses nothing up.

A caller who gets the share and doesn't prove the password has made a guess. The new PC shows the
next code at once after the first guess. Then it waits 3 seconds, and twice as long after each
further one, up to five minutes. Showing codes again (`showCode`) starts this afresh.

- **Who knows the address** has one guess in 810,000, and then the code is gone. Nothing that was
  sent helps to try the others. They can use codes up, so that the next one comes later.
- **Who takes the place of the new PC** has one guess for each time the user types a code.
- **The relay** can do both, and no more. Passing messages on between two sealed lines of its own
  fails, since the proofs hold only for the line they were made on. It knows every address, so it
  can guess at each new code. The waits leave it about 290 guesses a day. On a PC that shows codes
  all the time, that is an even chance after more than five years.

## Why entries are not signed

Entries are not signed because the sealed line already proves who is talking, and a
PC speaks only for what its own user linked there. Nobody passes anything on, so
there is no shared history to sign, judge, or flood.

## Departure from the plan

The original plan had every computer keep the same list by passing entries and
removals around. Anas chose the one-step page design instead, accepting three costs:

- PCs see each other only when added from the same computer.
- A PC is removed for everyone on the computer where it was added.
- If that computer is lost, the others are added again.

## Known and accepted

- A computer that may control a PC owns it, also when hacked, until it is removed,
  and can put any PC on its page or take it off.
- The switch under "Control this computer" is about this one computer. A computer that is off here
  may still control the user's other PCs, and those may control this one. To cut it
  off everywhere, remove it.
- A PC that is off learns of a removal when it next reaches the computer that removed
  it. Until then its saved page holds.
- A computer restored from an old backup has its old list back, with PCs removed
  since then.

## The key

Whoever reads a PC's private key can act as that PC. So it is kept apart from the list
and settings, and `LinkStorage` has its own calls for it. The caller guarantees:

- On a computer, `saveKey` and `loadKey` use the system keychain, as
  `electron/remoteAccess.cjs` does, and throw while it is locked.
- On a worker, it is a file with mode 0600 in a folder with mode 0700, written to a
  temporary file and renamed.

`loadKey` returns null only when no key was ever saved: null makes a new key, and then
the old list no longer counts. The key is never part of an error, a log or the list.

## Who runs it

- **The engine** opens the links through `linkHost.ts`. Before the first link, and after
  leaving, it opens no line, sets no timer and never asks for the key. From the first link
  on it goes online at every start, also with an empty list: a PC that was removed while it
  was off still has to hear it. Only DROIDEX's own window can show codes, add or remove PCs:
  `window.droidex.yourPcs` goes over Electron's private line to the engine
  (`windowLine.ts`). The bridge, which a phone and agents reach, has no such command.
- **The worker** is `sidecar/dist/worker.mjs`, one file that needs only Node 22.13 or newer:
  without arguments it shows a code if it isn't linked yet, and then stays ready. It also knows
  `autostart on` or `off`, and `leave`. It keeps everything in `~/.droidex/droidex-worker`, and two
  never share that folder. `npm run worker:pack` puts it into the npm package `droidex`, in
  `sidecar/dist/npm`, for `npx droidex`.
- **Starting with the PC** is up to the user, whom the worker asks once. `workerService.ts` then
  makes a systemd user service or a LaunchAgent, which never shows a code, and `leave` removes it.

Both answer the `run.*` calls with `createRunHost` from `../runs`, and keep the project copies
beside the list. On the asking side `LinkHost` is the `LinkedPcs` that `run_on` uses. A chat
gets that tool when it opens while a PC is linked.

## Files

| File | Owns |
| --- | --- |
| `myPcs.ts` | This PC, adding and joining, page refreshes, and its open links. Start here |
| `linkCode.ts` | The code: showing it on one PC and finding that PC from the other |
| `cpace.ts` | CPace, as in draft-irtf-cfrg-cpace-21, tested with its vectors |
| `linkStore.ts` | The key and saved state (`parent`, `children`, `pages`, `off`) |
| `pcList.ts` | Own entries, saved pages, and deriving the list, names, kind, and control |
| `linkCalls.ts` | The table of calls, per-PC running limits, and deduplication |
| `dialPc.ts` | Opening a link, and being dialled |
| `pcLink.ts` | Sealed pipes and calls both ways over `Tunnel` |
| `linkHost.ts`, `windowLine.ts` | The links of an engine, and what its window asks |
| `linkedUser.ts` | The line to Electron, which owns the user ID all linked computers share |
| `linkFile.ts`, `thisPc.ts` | The list on disk, and this PC's name and relay |

A new call is one entry in `LINK_CALLS`.

## Try it

`npm run link -- up` starts and links two real engines and the built worker on this machine,
with the real relay code and no real profile. `npm run link` shows what to do with them,
`npm run link -- down` removes them, and `npm run link -- check` goes through everything.

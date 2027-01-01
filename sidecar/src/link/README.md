# DROIDEX Link

Links a user's own PCs. Every link is sealed end to end and passes through the
relay that Remote uses, which can't read it. No PC is in the middle.

- A **computer** may ask the others to work. A **worker** only does what it is asked.
- A PC is its key. Its address at the relay (`pc-…`) is made from that key.

## What happens, in order

1. A computer makes a link. It works once, for ten minutes, and holds the
   computer's fingerprint, so nobody can stand in for it.
2. The other PC dials that address, checks the fingerprint, proves its own key and
   hands over the secret. A worker is in at once. A computer waits for Allow.
3. Every link begins with a computer syncing its list both ways (`list.sync`).
   Removals are applied before PCs, and a PC only takes the other side's PCs once
   the other side has all of its removals. A removal drops the removed PC and any
   PC not in the remover's `keep` list (unless invited here). A removed key never
   returns: to join again, a PC makes a new key.
4. Each call is checked when it arrives, against the list and the table `LINK_CALLS`.
5. When the line drops, the caller dials again and sends the call with the same id. It
   gets the first answer. If the other PC restarted meanwhile, the call is refused.
6. After five quiet minutes the link closes. The next call opens a new one.

## Why entries are not signed

The plan wanted signed entries. They are not signed, because the line already proves
who is talking and a computer on the list may add and remove anyway. Signatures made
every PC judge the past, and a hacked PC writes that past itself.

A hacked computer that may control a PC owns that PC until it hears of the removal,
and can also throw PCs off the list. Nobody gets in by that; the user links them again.

## The key

Whoever reads a PC's private key can act as that PC. So it is kept apart from the list
and settings, and `LinkStorage` has its own calls for it. The caller guarantees:

- On a computer, `saveKey` and `loadKey` use the system keychain, as
  `electron/remoteAccess.cjs` does, and throw while it is locked.
- On a worker, it is a file with mode 0600 in a folder with mode 0700, written to a
  temporary file and renamed.

`loadKey` returns null only when no key was ever saved: null makes a new key, and then
the old list no longer counts. The key is never part of an error, a log or the list.

## What it never does

- Give a linked PC any of Remote's desktop calls.
- Write to disk while nothing changes, or send more than half the relay's limit.
- Tell a PC that is off. It learns of a removal when it next links, and until then it
  still accepts the removed PC.

## Files

| File | Owns |
| --- | --- |
| `myPcs.ts` | This PC, join links, two-way list sync, and its open links. Start here |
| `linkStore.ts` | The key and everything saved, through the caller's `LinkStorage` |
| `pcList.ts` | The list of PCs and removals: add, remove, sync, who may control this PC |
| `linkCalls.ts` | The table of calls, per-PC running limits, and that none runs twice |
| `dialPc.ts` | Opening a link, and being dialled |
| `pcLink.ts` | Sealed pipes and calls both ways over `Tunnel` |

A new call is one entry in `LINK_CALLS`.

## Try it

`npm run link` shows the commands: two computers and a worker on this machine, with the
real relay code and no real profile. `npm run link -- check` goes through everything.

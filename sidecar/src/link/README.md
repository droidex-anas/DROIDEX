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
3. Every link begins with a computer sending its list. Entries count only when signed
   by a computer on the list. A removal always wins, and a removed key never returns:
   to join again, a PC makes a new key.
4. Each call is checked when it arrives, against the list and the table `LINK_CALLS`.
   Turning control off refuses new work, while what was already accepted finishes and
   delivers its result. Removing a PC ends everything it runs.
5. When the line drops, the caller dials again and sends the call with the same id. It
   gets the first answer. If the other PC restarted meanwhile, the call is refused, and
   `mayRetry` tells callers whose work may safely be asked for twice, as a run's may.
6. After five quiet minutes the link closes. The next call opens a new one.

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

- **The engine** opens the links through `linkHost.ts`. Without a linked PC it opens no
  line, sets no timer and never asks for the key. Only DROIDEX's own window can add, allow
  or remove PCs: `window.droidex.yourPcs` goes over Electron's private line to the engine
  (`windowLine.ts`). The bridge, which a phone and agents reach, has no such command.
- **The worker** is `sidecar/dist/worker.mjs`, one file that needs only Node 22.13 or newer:
  `serve <link>`, `serve`, `autostart on` or `off`, and `leave`. It keeps everything in `~/.droidex/droidex-worker`, and two
  never share that folder.
- **Starting with the PC** is up to the user, whom the worker asks once. `workerService.ts` then
  makes a systemd user service or a LaunchAgent, and `leave` removes it.

Both answer the `run.*` calls with `createRunHost` from `../runs`, and keep the project copies
beside the list. On the asking side `LinkHost` is the `LinkedPcs` that `run_on` uses. A chat
gets that tool when it opens while a PC is linked.

## What it never does

- Give a linked PC any of Remote's desktop calls.
- Write to disk while nothing changes, or send more than half the relay's limit.
- Tell a PC that is off. It learns of a removal when it next links, and until then it
  still accepts the removed PC.

## Files

| File | Owns |
| --- | --- |
| `myPcs.ts` | This PC, join links, and its open links. Start here |
| `linkStore.ts` | The key and everything saved, through the caller's `LinkStorage` |
| `pcList.ts` | The signed list: add, remove, merge, lineage, who may control this PC |
| `linkCalls.ts` | The table of calls, per-PC running limits, and that none runs twice |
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

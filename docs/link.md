# DROIDEX Link

Link your own PCs, and say "run the tests on my Linux PC". The agent sends the project as
it is now, runs the command there and brings back the result. Your laptop stays cool.

There is no port to open and no SSH to set up. The PCs meet at the relay that
[Remote](remote.md) uses. Every link is sealed end to end, so the relay can't read it.

```text
  MacBook (computer) ──────┐
                           │
  Desktop (computer) ───── relay ───── Linux PC (worker)
                           │
        sealed end to end, the relay only passes it on
```

- A **computer** runs DROIDEX and may ask your other PCs to work.
- A **worker** has no window and only does what it is asked. It needs Git and Node 22.13 or
  newer, and no sign-in to GitHub or an AI.

Everything about it stands under **Settings → Connections**. **Control this Mac** lists what
may control this one, together with your phones and browsers. **Control other devices** lists
the PCs an agent here can run things on. Developers can [try it](#try-it) with copies on one PC.

## Link a PC

The new PC shows a code such as `K7M4-QX9P`. You type it on a computer you already use.

1. **On the new PC,** open **Settings → Connections** in DROIDEX and choose **Connect this PC**.
   For a worker, run `npx droidex` in a terminal instead. On a Mac or Linux PC, it asks whether
   to start with the PC from then on.
2. **On your computer,** choose **Control other devices → Add a PC** and type the code.
3. It shows the name of the new PC. Check it, choose **Link**, and both are linked at once.

A code works once and for ten minutes. When it has run out, or a wrong one was typed, the new PC
shows the next one by itself. The arrows under the code do the same at once. Closing its window
ends the code.

On a worker, `npx droidex leave` forgets your computers and deletes its copies of your projects.

**Add all your PCs from the same computer.** Each PC tells only what you linked on it, and
nobody passes that on. This has three consequences:

- PCs see each other only when you added them from the same computer.
- You remove a PC for everyone on the computer where you added it.
- If you lose that computer, you link the others again.

A removed PC can't come back without a new code. If a PC is off or has no internet at that moment,
DROIDEX names it. It learns of the change within ten minutes of being back, once the computer
you removed it on is on too, and keeps its old list until then.

The switch next to a PC under **Control this Mac** is about this one computer. Turning it off
refuses new commands here, and one that already runs finishes. The other PC can still use the
rest of yours, and those can use this computer. To cut a PC off everywhere, remove it, which also
stops what it runs.

A computer that may control a PC can run anything there as you. Link only PCs that are yours.

## Run a command there

Ask in any chat: "Run the tests on my Linux PC." The chat's access level
decides whether you are asked first, as for any other command, and the question names the command
and the PC. "From now on run the tests on my Linux PC" keeps the choice for the project.
After linking your first PC, start a new chat for it.

- **What travels:** the project's files, unsaved work included. The first run sends all of them,
  every later one only what changed. They go into a copy of their own there.
- **What doesn't:** the Git history and the branches, so a command that compares with a
  branch fails there. Submodules and Git LFS are not supported, and one run sends at most 200 MB.
- **Private files stay here:** `.env` files, private keys, sign-ins and cloud credentials that Git
  doesn't track. The result names them. A secret in a file with an ordinary name isn't recognised.
- **Packages** are installed there when a lock file changed.
- **Longer than 45 seconds:** the chat goes on, and the result arrives by itself. A command may
  take an hour, and a PC runs one at a time.

Both PCs keep the output for seven days.

A computer can be reached while DROIDEX is open. When its last window is closed, its engine stops,
unless Remote or Bot keeps it running. A worker that starts with the PC is always there.

## Try it

You need no second PC and no account. This starts two DROIDEX engines, a worker and a relay on
your machine, each with its own data, and links them:

```bash
npm run link -- up
npm run link -- mac pcs
npm run link -- mac run vm ~/my-project npm test
npm run link -- down
```

`npm run link` shows the other commands, and `npm run link -- check` goes through all of it.

How it works inside: [the links](../sidecar/src/link/README.md) and
[the runs](../sidecar/src/runs/README.md).

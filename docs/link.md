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

Choose **Control other devices → Add a PC** on a computer. It makes a link, which works once and
holds for ten minutes.

- **For a computer,** open **Settings → Connections** there, choose **Paste a link** and paste it.
  Then your first computer asks whether to allow it. Closing that question is no answer: the
  computer goes on waiting under **Control this Mac** with **Review**.
- **For a worker,** run the command you see there and keep it running. It is in at once.

A worker gets the link as part of its command, so someone else signed in to that same PC could
read it there and use it first. Your new PC then says that the link was already used. If you
didn't use it yourself, remove the PC that joined with it and make a new link.

**Add all your PCs from the same computer.** Each PC tells only what you linked on it, and
nobody passes that on. This has three consequences:

- PCs see each other only when you added them from the same computer.
- You remove a PC for everyone on the computer where you added it.
- If you lose that computer, you link the others again.

A removed PC can't come back without a new link. If a PC is off or has no internet at that moment,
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

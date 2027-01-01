# sidecar/src/link

Sealed PC-to-PC links over DROIDEX's existing relay and encryption (`packages/remote`).

## What it does
- Gives each PC (`computer` or `worker`) a P-256 identity and its own `pc-` address.
- Keeps a signed list of PCs (`pcList.ts`): adds and removes are signed by computers, removals always win, removing a computer re-signs what it added that should stay, and workers receive only computers.
- Joins PCs with one-time ten-minute links (`joinLink.ts`): workers join immediately, computers wait for one Allow on the inviting computer.
- Runs incoming calls through one allowlist (`linkCalls.ts`: `ping`, `list.sync`), checking membership, kind, `mayControl`, message size, and call-id deduplication on every call.
- Manages the relay socket, outbound dialling, priority queuing (small messages first, <= 512 KiB/s), reconnect, 5-minute idle close, and 24-hour key rotation (`pcLink.ts`).

## What it never does
- Never exposes `REMOTE_DESKTOP_METHODS` over a PC link.
- Never lets a worker call a computer, add/remove PCs, or create invites.
- Never writes to disk while idle or modifies the relay / Remote behavior.

## Order things happen
1. `LinkNode.create({ name, kind, relayUrl, load, save })` loads or generates the PC key and signed list.
2. `node.start()` claims `pc-<hex>` at the relay and opens one `RelayConnection`.
3. `node.invite(kind)` makes a one-time link; `other.join(link)` proves its key over a pinned `SecureChannel` (and waits for `node.allow(name)` if it is a computer).
4. `node.call(target, method, args)` opens or reuses a `PcLink`, sends a unique `callId`, and reconnects once on a dropped line without re-running the call.

## Run alone
```bash
node tools/run-tests.mjs sidecar/src/link/linkCalls.test.ts
npm run link -- check
```

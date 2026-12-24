# Approval

What the user sees when an agent waits for a yes: a command to run, a file to change, a tool or a Mac app to use, a command that needs a saved secret, a Project worker's request.

- **Heading**: who asks and for what, in `body-strong`, with the agent's reason or the file's path under it in `body` and `text-muted`. No icon: the card itself says it is waiting.
- **The thing asked about** comes next, in full. `CommandBlock` shows a command or a tool's input in a [ToolPanel](ToolPanel.md), in `text-primary`, wrapped. `ChangeBlock` shows every line of a diff.
- **Answers** are rows, the same ones the access picker in the composer uses: the label, and under it what picking it does. Allow once comes first, then Always allow (only when the harness can remember it), then Deny. One row is lit as in an open picker: the first at rest, then the one under the pointer. Keyboard focus adds the ring, so it is never mistaken for the lit row. A Project's gate and an entry in Needs you say Approve, since they can cover a plan or a step as well as one request, and their rows are the label alone.
- **Say what Always allow covers.** Codex holds it to the command, files or tool in this chat. The other harnesses keep rules of their own, so the row says it can go further.
- While an answer is on its way the rows stay in place, the picked one says "Sending…", and they send nothing more.
- An approval never takes focus and has no shortcut, so typing in the composer cannot answer one.
- Above the composer it sits on `DockedCard`, the `surface` card it shares with the plan bar and the secret request. More requests behind it show as "2 more waiting".

Implemented by `Approval`, `CommandBlock`, `ChangeBlock` and `ApprovalAnswers` in `src/components/Approval.tsx`.

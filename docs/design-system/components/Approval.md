# Approval

What the user sees when an agent waits on them: a command to run, a file to change, a tool or a Mac app to use, a secret to paste, a question, a Project worker's request. They are one card: words on the card's surface, with no icon and no badge for what it is.

- **Heading**: who asks and for what, in `body-strong`, with the agent's reason or the file's path under it in `body` and `text-muted`. No icon: the card itself says it is waiting. A secret's name ends the heading in `text-warning`.
- **The thing asked about** comes next, in full. `CommandBlock` shows a command or a tool's input in a [ToolPanel](ToolPanel.md), in `text-primary`, wrapped. `ChangeBlock` shows every line of a diff.
- **Answers** are `ChoiceRow`s, the same rows the access picker in the composer uses: the label, and under it what picking it does. As Full access does there, an answer that stops the agent asking again (Always allow) has its label in `text-warning`, and it is the only one with a colour. Allow once comes first, then Always allow (only when the harness can remember it), then Deny. One row is lit as in an open picker: the first at rest, then the one under the pointer. Keyboard focus adds the ring, so it is never mistaken for the lit row. A Project's gate and an entry in Needs you say Approve, since they can cover a plan or a step as well as one request, and their rows are the label alone.
- **Say what Always allow covers.** Codex holds it to the command, files or tool in this chat. The other harnesses keep rules of their own, so the row says it can go further.
- While an answer is on its way the rows stay in place, the picked one says "Sending…", and they send nothing more.
- An approval never takes focus and has no shortcut, so typing in the composer cannot answer one.
- Above the composer it sits on `DockedCard`, the `surface` card it shares with the plan bar and the secret request. More requests behind it show as "2 more waiting".

## Questions and secrets

- **A question** has the question as its heading, its topic and "Choose any that apply" muted under it, then the choices, then a field for the user's own words beside Submit. A picked choice stays lit and carries the `PickedMark`. A, B, C or 1, 2, 3 pick once the card has focus; the letters are not drawn.
- **A secret to paste** has the field beside Save, one line on where it is kept, then rows: use a saved one, get a new one, Deny. One the user already pasted in the chat has no field: Save and Deny.
- **A key for a site** ends the heading with the site, says under it that DROIDEX adds the key itself, and shows in `text-warning` when the key was saved for another service. Then Allow with that site, which lasts, and Deny.
- **A site to sign in to** ends the heading with the site. With a saved login it shows only: use it once, always use it here, sign in another way, Not now. Another way, or no saved login, shows the username and password fields, then rows to import the sign-in from another browser, to sign in on the page, and Not now.

Implemented by `ChoiceRow` in `src/components/ui/Choice.tsx`, and `Approval`, `CommandBlock`, `ChangeBlock` and `ApprovalAnswers` in `src/components/Approval.tsx`.

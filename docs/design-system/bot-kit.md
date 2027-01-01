# Bot kit

Every part of the Bot's UI on one page, live and in both themes. Look here before you draw something new for the Bot, and judge a change here before it goes in the app.

```bash
npm run bot-kit
```

It also opens at `/bot-kit.html` on any dev server that is already running. It is a dev page: the app's build leaves it out, and nothing in the app links to it.

## What is on it

| Page | Parts |
| --- | --- |
| Bot (its sidebar row) | The whole chat: write to it, answer its question, open its panel |
| Character | Moods, sizes, the marks for a state, and the look chooser |
| Chat | Texts, links, typing, receipts, questions, jobs, the field, and its texts in other chats |
| Cards | Approvals, offered teammates, plans, teams, goals, pull requests, its browser, and notes around the app |
| Menu bar | Its menu bar icon on a light and a dark bar, and its panel: compact, expanded and dropping down by itself |
| Settings | Reminders, notes, accent, what it thinks with, and usage |

Each part stands under the name you import it by and the file it is in. **Not in the app yet** marks a card that is drawn and ready, but shown nowhere so far. Use it before you make a new one, and take the mark off when you do.

## Building with it

- **Start from the shell.** Every card is a `BotCard` with `BotCardHeader`, `BotCardRow`, `BotCardBody` and `BotCardActions` (`src/components/bots/kit/BotCard.tsx`). They hold the lines: 20 from the edge, 12 after the mark.
- **State is a mark, not a word.** `MoodMark` says what the Bot is up to, `StatusIcon` where a job or an agent stands. A word joins it only when you have to act.
- **Texts keep the shapes of Messages.** Use `BubbleShell` and its tail, and never draw a bubble by hand.
- **Texts stay whole, and open in the sheet.** A bubble never folds. `ReadingSheet` opens a text of any length from behind the field, from the Open button beside its bubble, and a long paste opens there too. Send anything else to read there with `read()`, not to a dialog.
- **Your side has the accent.** Set `accentStyle` once around the chat and use `bot-accent-fill` inside it. No other part of a card takes the accent.
- **The chat never shows a tool call.** What the Bot does shows as typing, a job card or its browser.
- **One thing to press first.** A card has one filled button. Approve and merge are `success`, deny is `danger`, and later is `ghost`.

## Adding a part

1. Build it in `src/components/bots/`, with its data as props.
2. Give it a `Specimen` on its page in `src/bot-kit/`, in every state it has.
3. If it asks the Bot for something, answer that in `src/bot-kit/sampleBot.ts`, which stands in for the sidecar.

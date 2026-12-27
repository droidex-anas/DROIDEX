# Toast

A quiet, raised card for results, errors and updates. Colour lives only in its 16px status icon: no dots (but for a chat that waits on you, below), no coloured side bars, no tinted backgrounds.

**Anatomy**
- `raised` fill, `radius-lg`, `shadow-lg` (which carries the edge, so no border), 356px wide.
- Padding `space-3` on top, bottom and right, 14px on the left.
- A 16px filled status icon aligned to the title's first line:
  - `success`: circle check;
  - `danger`: circle alert;
  - `warning`: triangle;
  - `link`: circle arrow, for updates;
  - `text-muted`: spinner, for loading.
  
  Info toasts have no icon.
- Title in `body-strong`. Optional description in 12/16 `text-secondary`, one line saying what happened or what to do next.
- One text action at most (Undo, Retry, Restart, View): a `control-sm` (28px) chip with `radius-md` in `text` at 6%. The close button is a `control-sm` ghost X.

**Behaviour** (target specification; `src/components/ui/Toaster.tsx` currently ships a subset of this behaviour)
- **How long each stays:**
  - Success and info: 4s, or 6s when the toast has an action.
  - Warning: 6s.
  - Error, update and loading: stay until dismissed or replaced.
- **Standing notices:** something wrong with the app itself (the agent runtime, history, unfinished setup) is a toast that stays for as long as it is true (`useStandingToast`). It changes in place when the state does and goes when the state ends. A state that usually passes, such as a reconnect, waits 1.5s before it shows. Never put one in the page's layout: a row that comes and goes at the top moves everything under it.
- **Pausing:** hovering the stack, focusing it, or leaving the window pauses every countdown. When it resumes, each picks up where it stopped.
- **Close button:** on persistent toasts it's always visible. On timed toasts it appears only on hover, so a passing "Pushed to remote" stays clean.
- **Repeats:** raising the same toast again counts up (×2) instead of stacking a duplicate.
- **In-place updates:** loading → success or error, and progress ticks, change the toast where it is (the icon cross-fades with a 2px blur), so it never pops out and back in.
- **Position:** bottom-right, 16px from the edge, above the composer when one is docked there. Newest at the front. Up to 3 peek out behind, 10px apart and each 5% smaller, with only their edges showing. Hovering fans the stack out 8px apart.
  - While a design board is on screen, the stack sits in the board's own bottom-right corner instead: clear of a panel docked over it, and above the board's zoom bar or toolbar where either would meet the stack.
- **Motion:** enter rising 16px on the stack spring (520 / 38), exit in 120ms with a fade and a slight shrink. Swipe right to dismiss.
- **Keyboard:** ⌥T focuses the newest toast and Escape dismisses it. Errors use `role="alert"` and everything else `role="status"`.

**Other chats**
- While DROIDEX is in front, a chat off screen that finishes, fails or needs you shows a card at the top right, 12px under the window bar: a mark, the title and up to two lines. In the background it is a desktop banner instead. Settings turns either off.
- A finished chat carries its harness mark and the start of its reply, and leaves after 7s. One that failed carries its status icon and one that waits on you the sidebar's yellow dot; both say why and stay until you open them, close them or answer elsewhere.
- `raised` at 80% over a 12px blur, so the page stays in sight behind it. It slides in 24px from the right on the panel spring (400 / 40), and older cards move down for it.
- The Bot's card is the same, with its face at 40px in place of a mark, and up to three lines of what it said. Its banner shows its face too.
- The whole card opens the chat. A chat has one card, which changes where it is when there is more to say, and at most three show; a finished chat's card is the first to make room.
- The text names the kind of step, never the command or path: a banner can show on a lock screen.

**Copy**
- The title is the result, in a few words: "Pushed to remote", "Push failed", "Update ready".
- The description says why or what next. Never a stack trace, never "Error:", no exclamation marks.
- Every error says what the person can do: offer Retry, or name the fix.

**Don't**
- Use a toast for something that needs a decision. That's a dialog.
- Toast what the UI already shows. Copy shows a check in place, and a selected row is visibly selected.
- Show more than 5 at once. The oldest is dismissed first.

The app's toaster is `src/components/ui/Toaster.tsx`.

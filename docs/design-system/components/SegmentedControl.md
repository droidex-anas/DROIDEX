# SegmentedControl

One choice among two to five options, side by side on one track: a mode, a period, a view, a property value. `Tabs` is the same control when the options switch the panel underneath.

- Track: `elevated` fill, `radius-md`, 2px inner padding and 2px between segments. `control-sm` (28px) tall in panels and toolbars, `control-md` (32px) in settings rows and page toolbars.
- Segments: `label` text, `space-2.5` side padding, `radius-sm`. Unchosen text is `text-muted` and steps to `text` on hover; the chosen text is `text`.
- Thumb: under the chosen segment, `raised` with `shadow-sm` on light and `active` on dark, where the raised rung is too close to the track. A pick slides it across from the segment it left over 250ms, smooth out (`move`); with reduced motion it lands.
- An option is a word, or a 16px icon when the word would not fit. An icon segment carries its word as its tooltip and accessible name.
- In a panel that fills its width, segments share it: icons evenly, words each by their own length. Options past what the row can hold go in a trailing ⋯ segment that opens a menu; the ⋯ takes the thumb while one of them is chosen.
- A trailing count or diff stat may follow a tab's word.
- Keyboard: one tab stop, the chosen segment. The arrows move the choice and wrap at the ends, Home and End go to the first and last. Radio segments also take Up and Down, as native radios do. Read-only shows the value and takes no picks.
- Roles: `radiogroup` of `radio` for a choice, `tablist` of `tab` with `aria-controls` for tabs. The group always has a name.
- Not for long or open-ended lists (use Select), for on/off (use Switch), or for closable document tabs.
- The consumer provides the name, options, value and change handler, and for tabs the tab ids and the panel id.

Implemented by `SegmentedControl` and `Tabs` in `src/components/ui/SegmentedControl.tsx`.

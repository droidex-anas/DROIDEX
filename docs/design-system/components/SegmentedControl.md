# SegmentedControl

One choice among two to five options, side by side on one track: a mode, a period, a view, a property value. `Tabs` is the same control when the options switch the panel underneath.

- Track: `elevated` fill, `radius-md`, 2px inner padding and `space-1` between segments. `control-sm` (28px) tall in panels and toolbars, `control-md` (32px) in settings rows and page toolbars.
- Segments: `label` text, `radius-md`, and `space-2.5` side padding around a word or `space-1.5` around an icon, tightening to `space-1.5` and `space-1` in a row that fills its width. Unchosen text is `text-muted` and steps to `text` on hover; the chosen text is `text`.
- Thumb: under the chosen segment, `raised` with `shadow-sm` on light and `active` on dark, where the raised rung is too close to the track. A pick slides it across from the segment it left over 250ms, smooth out (`move`); with reduced motion it lands.
- An option is a word, or a `size-icon-sm` icon when the word would not fit. An icon segment carries its word as its tooltip and accessible name.
- A row of brand marks (the harness picker) names only its chosen segment: the chosen mark carries its word beside it and takes its own length, the other marks share the rest, and on a pick the marks glide to their new places as the thumb slides. Marks keep their own colours.
- A segment that cannot be chosen now is dimmed to 40%, takes no pick, is skipped by the arrows, and says why in its tooltip.
- In a panel that fills its width, segments share it evenly, except that a word beside icons takes only its own length. Options past what the row can hold go in a trailing ⋯ segment that opens a menu; the ⋯ takes the thumb while one of them is chosen.
- A trailing count or diff stat may follow a tab's word.
- Keyboard: one tab stop for the segments, the chosen one, and a second for a trailing ⋯ segment. The arrows move the choice and wrap at the ends, Home and End go to the first and last. Radio segments also take Up and Down, as native radios do. Read-only shows the value and takes no picks.
- Roles: `radiogroup` of `radio` for a choice, `tablist` of `tab` with `aria-controls` for tabs. The group always has a name.
- Not for long or open-ended lists (use Select), for on/off (use Switch), or for closable document tabs.
- The consumer provides the name, options, value and change handler, and for tabs the tab ids and the panel id.

Implemented by `SegmentedControl` and `Tabs` in `src/components/ui/SegmentedControl.tsx`.

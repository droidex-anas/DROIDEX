# Announcement

How DROIDEX shows something new: the thing itself on top, a few words under it. Every launch, tip and advert in the app is one of these. There are no cards in the sidebar, no banners across a page and no second design.

**Anatomy**
- A 560px `Dialog` in two parts, the picture above and the words below, each to the dialog's edge.
- **The picture** is 8:5 and floats in the DROIDEX sky (`.announcement-sky`): near-black, with `brand-orange` coming up from the bottom left. It is the same for every launch, in both themes, and in setup and Remote. The sky is smooth and still. No halftone, texture or photograph behind it.
- **The words** are the feature's name in `label` and `text-muted`, a `heading` title that says what you get, and one or two sentences in `body`.
- **One button** that takes you there, bottom-right. Close is a cross over the picture.

**The picture**
- Show the feature itself, built from the app's own parts (`Row`, `Button`, `SectionHeader`), so it follows the theme and cannot go out of date. A drawing stands in only for what has no screen of its own, such as Remote's link between two machines. A Mac window or an iPhone comes from `src/features/scenes/Devices.tsx`, drawn to the real one's measurements.
- A short story is a `Film` (`src/components/ui/Film.tsx`): a list of beats and how long each holds. It loops, has a pause button, and shows its most telling beat under reduced motion. Keep it under 15 seconds and end on what the user gets.
- It is hidden from screen readers and takes no focus, so the words must say the same.
- Show only what the app does today, with sample content and never anyone's chats.

**The words**
- The title is what changes for the user, in sentence case with no exclamation mark: "Your next prompt, already written", not "Introducing Suggestions".
- Something that is off says where to turn it on, and its cost stands beside the switch in Settings. The button never turns it on by itself.

**Behaviour** (`src/features/announcements/Announcements.tsx`)
- One each time the window loads, newest first, each once ever. Closing it is final.
- Only for people who do not use the feature yet.
- It waits until nothing was pressed for a few seconds, the focused field is empty, and no dialog, Settings or web page has the user's attention. A launch that began with setup shows none.
- The focus goes to its words, so a stray key presses no button.

To add one, write a component that returns an `Announcement` beside its feature, then add its id, its condition and a lazy import to `Announcements`. Take it out again once most people have seen it.

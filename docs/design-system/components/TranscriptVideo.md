# TranscriptVideo

A video in a reply, played where it stands. It is written as `![label](clip.mp4)` or `<video src="clip.mp4" label="…"></video>`.

- **Frame**: a `surface` card at `radius-lg` with the picture `space-1` inside it at `radius-md`, so a dark recording keeps its edge on a dark chat. The card is as wide as the reply. A clip taller than 4:3 stands in the middle of a 4:3 box.
- **Controls**: one row under the picture, never over it, since agents mostly show screen recordings whose bottom edge matters. Play, the track, the time, Mute only when there is sound, Full screen. A press on the picture plays and pauses.
- **Track**: 4px, `text` on `raised-pressed`, in a `control-sm` hit area. Its thumb shows on hover and keyboard focus; the arrow keys, Home and End seek.
- **Label**: the author's words under the card in `body` and `text-muted`. Without any, nothing.
- **Can't play**: one quiet row naming the clip.
- **Remote**: the phone shows that row too, since its tunnel carries pictures only.

Implemented by `TranscriptVideo` in `src/components/media/`. `remarkVideoTags` in `src/lib/` reads the tag.

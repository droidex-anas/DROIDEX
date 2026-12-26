# Skills

A skill is a folder with a `SKILL.md`. Settings > MCP servers > Skills lists the
ones a chat in the current folder can load on every installed harness: those in
the project, the shared ones in `~/.agents/skills` and those in each harness's own
folders. Every answer is read from disk. Opening the page starts no chat and
writes nothing. Skills from plugins, and those built into a harness, are not
listed.

## Copies

Skills with the same name in their `SKILL.md` are one row, since that is how
harnesses tell them apart. A link to a skill is the same copy in another folder.
The row says how many copies there are and whether their `SKILL.md` files differ,
and under it each harness has the copy it uses, at the place where it finds it:

| Harness | Reads | With several copies |
| --- | --- | --- |
| Claude Code | `.claude` in the project and home. Not `~/.agents` | home first, then the nearest project folder |
| Codex | `.agents` and `.codex` in the project, `~/.agents`, `~/.codex` | loads them all |
| Droid | `.factory`, `.agents` and `.agent` in the project and home | the nearest project folder first, then home |
| OpenCode | its own folders, `.agents` and `.claude` | its own folders, then `.agents`, then `.claude` |
| Devin | `.devin`, `.cognition` and `.agents`, and other harnesses' folders its settings import | its own folder hides `.agents` beside it, and every other copy is loaded |

## Copy to shared

Copy to shared puts a copy of a listed skill in `~/.agents/skills`, and leaves the
original where it is. With several copies, each has its own button, because they can
differ in files other than `SKILL.md`. Nothing is copied, and the page says why, when:

- the shared folder already has that name, even as an empty folder made a moment ago
- another folder or a changed `SKILL.md` has taken its place since the page listed it
- the skill has a link to something outside its own folder
- `~/.agents` or `~/.agents/skills` is itself a link, since the copy would land elsewhere

The copy is made beside its final place and moved into it when it is complete.

## Switching a skill off

A switch applies to new DROIDEX chats and is kept in `skill-switches.json` in
DROIDEX's data folder. Where the copy a harness uses is a
project's own, the skill is switched off for that project alone. A switch that cannot be
saved changes nothing. No harness's own settings change:

| Harness | How a chat goes without a skill |
| --- | --- |
| Claude Code | `skillOverrides` in the chat's settings, by folder name |
| Codex | `skills.config` in the thread's config |
| Droid | `disabledSkills` in the settings file passed for the one session |
| OpenCode | a permission rule that denies the skill, which also takes it off the model's list |
| Devin | it cannot. The page shows the reason in place of a switch |

A harness can still leave out a skill that is on, by its own rules: Devin, for one,
skips some skills whose header is not valid YAML. Droid's skills are the ones in the
main login's home folder, not those of an Alt login.

An open chat keeps the skills it started with, because its history already names
them.

## Adding a harness

Each harness implements `HarnessSkills` in `sidecar/src/providers/skillListing.ts`:
the folders it reads, in the order it prefers them, and the reason if it cannot
leave a skill out. `skillHarnesses.ts` holds them, and the page works from that
alone. A harness with a switch also passes `skillSwitches.offFor(kind, cwd)` to its
chats.

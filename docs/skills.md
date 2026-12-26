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
and under it each harness has the copy it loads:

| Harness | Reads | With several copies |
| --- | --- | --- |
| Claude Code | `.claude` in the project and home. Not `~/.agents` | home first, then the nearest project folder |
| Codex | `.agents` and `.codex` in the project, `~/.agents`, `~/.codex` | loads them all |
| Droid | `.factory`, `.agents` and `.agent` in the project and home | the nearest project folder first, then home |
| OpenCode | its own folders, `.agents` and `.claude` | its own folders, then `.agents`, then `.claude` |
| Devin | `.devin`, `.cognition` and `.agents`, and other harnesses' folders its settings import | its own folder hides `.agents` beside it, and every other copy is loaded |

## Copy to shared

Copy to shared puts a copy of a listed skill in `~/.agents/skills`, and leaves the
original where it is. It never replaces anything: where the shared folder already
has that name, nothing is copied and the page says so. The copy is made beside its
final place and renamed into it, so a copy that fails leaves nothing behind. A
skill with a link to something outside its own folder is refused, because the copy
would break or take files that are not part of it.

## Switching a skill off

A switch applies to new DROIDEX chats and is kept in `skill-switches.json` in
DROIDEX's data folder. A skill only a project has is switched off for that project
alone. No harness's own settings change:

| Harness | How a chat goes without a skill |
| --- | --- |
| Claude Code | `skillOverrides` in the chat's settings, by folder name |
| Codex | `skills.config` in the thread's config |
| Droid | `disabledSkills` in the settings file passed for the one session |
| OpenCode | a permission rule that denies the skill, which also takes it off the model's list |
| Devin | it cannot. The page shows the reason in place of a switch |

An open chat keeps the skills it started with, because its history already names
them.

## Adding a harness

Each harness implements `HarnessSkills` in `sidecar/src/providers/skillListing.ts`:
the folders it reads, in the order it prefers them, and the reason if it cannot
leave a skill out. `skillHarnesses.ts` holds them, and the page works from that
alone. A harness with a switch also passes `skillSwitches.offFor(kind, cwd)` to its
chats.

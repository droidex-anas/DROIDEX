# DROIDEX icons

Curved 24px icons for compact interfaces, one for each meaning. React 19
components, plain SVG files, outline/filled pairs, and optional colors, badges,
chips, and animation. No app runtime or Tailwind requirement.

The rules for drawing, naming and colour are in
[`docs/design-system/icons`](../../docs/design-system/icons/README.md). What each
icon stands for is recorded in [`tools/meanings.mjs`](./tools/meanings.mjs) and
shown in the gallery.

## Switching to 0.3.0

The renderer already imports this version from source. For a separate React 19
project, install the local tarball below. Replace `Sketch` with `DesignCanvas`
and `sketch.svg` with `design-canvas.svg`. Use `DesignCanvasFilled` for selection.
The gallery opens on 14px outlines. Try 13px for compact rows and search by
meaning, including “API key” and “pairing code”.

| Surface                            | Glyphs                                                                                |
| ---------------------------------- | ------------------------------------------------------------------------------------- |
| Task and plan                      | `Task`, `ListTodo`, `Plan`, `Specification`                                           |
| Progress                           | `Queued`, `CircleDashed`, `Spinner`, `CircleCheckFilled`, `CircleAlertFilled`         |
| Repository                         | `Worktree`, `GitBranch`, `GitCommit`, `GitPullRequestCreate`, `Laptop`, `Environment` |
| Add workspace                      | `FolderPlus`                                                                          |
| Activity and scheduling            | `Activity`, `Background`, `History`, `Automation`                                     |
| Images                             | `Picture`, `ImageDown`                                                                |
| Notes and files without thumbnails | `StickyNote`                                                                          |
| Links and clipboard                | `Link`, `ExternalLink`, `Copy`, `Check`                                               |
| Canvas                             | `Layers`, `Frame`, `Container`, `FormControl`, `Condition`, `LineBreak`               |

## Preview and build

Use Node.js 22. From the repository root:

```sh
npm ci
npm --prefix packages/icons run build
npm --prefix packages/icons run dev
```

Open <http://127.0.0.1:5198>. The gallery supports search, categories, size,
outline/filled, neutral/color, shadows, light/dark canvas, copy, and SVG download.
It also opens directly from `gallery/index.html`, without a server. If clipboard
access is unavailable, the inspector selects the code for manual copying.

```sh
npm --prefix packages/icons run build     # JS, declarations, SVGs, gallery
npm --prefix packages/icons run typecheck
npm --prefix packages/icons run lint
```

The repository's locked toolchain builds this package. Install dependencies at
the repository root, not inside `packages/icons`. TypeScript emits declarations;
Vite emits ESM with tree-shaking annotations so unused glyphs can be omitted.
Both lint commands use the repository's root ESLint configuration. The app
imports `@droidex/icons` through a source alias to the package's public entry
point, so development and tests do not need a package build first.

## Use in another project

This package is **not published to npm**. Any use in another project, including
your own projects, requires prior written permission from the copyright holder.
Only after obtaining that permission, build and install a local tarball:

```sh
cd /path/to/droid-maxxing/packages/icons
npm pack

cd /path/to/your-app
npm install /path/to/droid-maxxing/packages/icons/droidex-icons-0.3.0.tgz
```

The tarball contains compiled ESM, TypeScript declarations, CSS and SVGs.
Installing the repository's Git URL does not install this subdirectory package.
React 19 is a peer dependency. The package is marked private to prevent
accidental registry publication.

```tsx
import { Copy, Skill, SkillFilled, CircleCheckFilled } from '@droidex/icons';

<button aria-label="Copy message">
  <Copy size={16} />
</button>;

<Skill size={20} />;
<SkillFilled size={20} color="var(--accent)" />;
<CircleCheckFilled size={16} aria-label="Checks passed" />;
```

Icons inherit `currentColor`. Standard SVG props work, including `className`,
`style`, `color`, `strokeWidth`, and `aria-labelledby`. The default size is 24px;
CSS width/height overrides it. Icons are decorative unless labelled. Label the
button rather than its icon when the icon sits inside a control.

Filled variants have their own geometry. Detail cutouts are transparent, not
painted with a background color. Do not use `fill="currentColor"` to turn an
outline icon into a filled one.

## Optional color, badge and chip styles

```tsx
import { GhostFilled, Notebook, SkillFilled } from '@droidex/icons';
import '@droidex/icons/styles.css';

<span className="droid-icon-badge" data-droid-icon-tone="orange" data-droid-icon-shadow="true">
  <GhostFilled size={22} />
</span>;

<span className="droid-icon-chip">
  <SkillFilled size={16} data-droid-icon-tone="rose" />
  Design skill
</span>;

<span className="droid-icon-chip">
  <Notebook size={16} />
  Weekly review
</span>;
```

Omit the tone attribute for neutral icons. Available tones: `rose`, `green`,
`orange`, `blue`, `sand`, `violet`, `amber`, `pink`, `teal`. Override
`--droid-icon-rose`, etc. with your theme tokens. Set `--droid-icon-badge-size`
to change the 36px badge. These classes only style the elements you opt into;
they do not theme the app.

## Status and loading

```tsx
import { CircleDashed, CircleCheckFilled, Spinner } from '@droidex/icons';
import '@droidex/icons/styles.css';

<CircleDashed size={16} aria-label="Pending review" />;
<CircleCheckFilled size={16} aria-label="Complete" />;
<Spinner size={14} className="droid-icon-spin" aria-label="Working" />;
```

The pending ring is static. The spinner keeps a 75% arc, 2px stroke on the 24px
grid, and 1.8 seconds per turn. A short arc in the gap gently brightens and fades. Animation is opt-in and respects reduced motion.
Sizes and colors remain the caller's choice.

## SVG and catalog

Every component has a corresponding file in [`svg/`](./svg), using kebab-case:
`SkillFilled` → `svg/skill-filled.svg`. Copy inline SVG markup to retain
CSS `currentColor` inheritance. An SVG loaded through `<img>` cannot inherit
the surrounding page's color; set a color inside the file in that case.
The raw SVG spinner is static.

Outline and filled pairs include Skill, Hierarchy, Ghost, Chat,
ConnectedNodes, Gauge, Visualize, Mic, VoiceWave, Lightbulb, AlertTriangle,
Book, Books, Notebook, FileSearch, Cloud, CirclePlay, Bell, and CircleCheck.
`VoiceWaveFilled` is the round voice-mode button: a disc with the bars cut out.
The Modes category holds Lightbulb (plan mode), Brain (reasoning), Models
(model picker) and DesignCanvas (outline and filled); `Mcp` is the Model Context Protocol mark.
The Git category covers pull requests: GitPullRequest, GitPullRequestCreate,
GitFork, CodeReview and Repository are outline; the status glyphs
GitPullRequestDraft, GitPullRequestMerged, GitPullRequestClosed, Issue and
IssueClosed carry a soft tint on their state node.
The Computer category holds ComputerUse, ComputerHistory, Appshots, Plugins
and Browser.
Single-style glyphs such as Spinner, CircleDashed, Brain, Models, Mcp,
the Git status glyphs and arrows retain their original geometry in
filled preview mode.

The gallery and SVGs are generated from `src/`. Edit the source, then rebuild.
Gallery layout and controls live in `gallery/gallery.css` and `gallery/gallery.js`;
its HTML renderer and catalog live in `tools/`.

## License

The repository's [Apache License 2.0](./LICENSE) applies. You may reuse
these icons under its terms, which include keeping the attribution notices and
marking files you changed. The DROIDEX name and logo are not covered by the
license; see [TRADEMARKS.md](../../TRADEMARKS.md).

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Post-split measurements from perf phase 7 (#123) with modest headroom.
// Raised from 1_280_000 for the context-panel redesign (#216): the shared
// popover system and section rework added ~2.3KB to the entry chunk, which
// had only ~300B of headroom left on main.
// Raised from 1_285_000 for the activity inbox (#217): status derivation,
// the transcript digest, and the flyout view menu added ~6KB to the entry.
// Raised from 680_000 for Mermaid 11.16.1's security fixes: its new optional
// Cynefin diagram chunk is ~691KB; the initial renderer remains unchanged.
// Raised from 1_295_000 for the markdown initiative: the shared renderer's GFM
// tables and code cards, the live composer editor's wiring, and the sidebar
// title presentation added ~14KB to the entry. The editor engine itself stays
// lazy (ComposerEditor chunk, ~487KB).
//
// Raised again to 1_325_000 for link presentation (site marks, GitHub labels)
// and the composer's right-click menu, ~7KB together. The headroom above the
// current ~1_312_000 is deliberate: enough for ordinary work, small enough that
// a genuinely large addition still has to be argued for here.
//
// Raised from 1_325_000 to 1_340_000 for the UI polish pass (#222): app key
// bindings (~2KB), tool-call naming and MCP source marks (~2KB), file mentions
// in prose and chips that open Review (~1.7KB), native-surface obscuring and
// the measured banner stack (~0.6KB), plus small growth across the transcript
// rows and primitives. Those are the notable additions rather than the whole
// accounting: main had also drifted up over the days between the two raises,
// and this one covers both. The new headroom is again ~10KB.
//
// Raised from 1_340_000 to 1_350_000 for the inbox follow-ups on the same
// pass: status marks that settle on click (~2KB), hover intent for the view
// menu's cascade (~1KB), and check-rollup dots on PR icons (~1.5KB). The
// sidebar paints all three at first frame, so none can move off the entry.
//
// initialCssBytes raised from 95_000 to 97_000 for the transcript polish: the
// scroll-position edge fade on wide tables and code, hover-only scrollbars, and
// the tightened typography and inline-code pill added ~0.9KB of CSS.
//
// Raised from 1_350_000 to 1_365_000 for landing the provider-neutral UI stack
// (#258-#265, #274) beside the providers work: the files pane with its tree and
// preview, the running-processes menu, the update pill, and the utility pane
// rework measure ~2.6KB on top of main's entry. Main itself stood ~3.5KB over
// the old line after the ultra-effort level and the generated-image card landed
// without a bump, so most of the raise is catching up to what already shipped.
// Headroom above the merged ~1_356_100 is ~9KB.
//
// initialCssBytes raised from 97_000 to 100_000 on the same landing: main's
// generated-image grid and ultra-effort dots already measured ~1.2KB over the
// old line, and the stack adds ~0.8KB for the files pane chrome. The merged
// ~98_980 leaves ~1KB of headroom, in line with past CSS raises.
//
// Raised from 1_365_000 to 1_375_000 for voice mode: the app owns one
// conversation above the chat view, so the provider, the WebRTC negotiation,
// the microphone hook and the conversation's state (~10KB together) are on the
// entry by construction. Everything a conversation shows stays lazy: the full
// surface, the mini bar, the composer's orb and controls, the settings sheet
// and the chimes all load with the first conversation. The merged ~1_365_300
// leaves the usual ~9KB of headroom.
//
// Raised from 1_365_000 to 1_380_000 for Projects: the sidebar has to know
// which sessions are project threads before it paints, or threads flash into
// the chat list on every load, so the snapshot reducer and its wire validation,
// the sidebar filter and nav pulse, and the Threads pane's auto-open all sit in
// the entry. That is ~8.4KB measured against the pre-Projects base (1_362_540
// at fba7e24a); the route, the threads panel, the plan table and the attention
// notifier stay lazy. Headroom above the current ~1_371_000 is ~9KB.
//
// initialCssBytes raised from 100_000 to 101_500: that same base already
// measured 100_629, over the old line before any of this work, and Projects
// lands ~0.3KB under it. The raise covers main's drift, not the feature.
//
// Raised from 1_380_000 to 1_390_000 when Projects landed on top of voice mode.
// Each fit its own line against their shared base (1_356_068 at b28af864):
// main with voice mode measured 1_369_293 and Projects 1_368_883. Both keep
// their state on the entry by design, so together they measure 1_382_099.
// Nothing moved off the entry to make room; the new headroom is ~8KB. The
// merged CSS of 100_276 is over main's 100_000 line, so Projects' 101_500
// stays.
//
// Lowered from 1_390_000 to 1_385_000 when the voice call left the entry.
// VoiceProvider keeps only the controls a chat reads; the WebRTC negotiation,
// the microphone hook and the call's view logic now load with the first
// conversation (the VoiceCall chunk, ~6KB). The entry measured 1_377_273
// against 1_382_099 before, so the headroom stays ~8KB.
//
// Main meanwhile raised its own line from 1_375_000 to 1_390_000 for the
// DroidProxy provider marks in the composer and picker, plus bridge
// validation, with the settings page lazy; main alone measured ~1_381_450.
//
// Raised to 1_398_000 when Projects landed on top of DroidProxy. Each fits its
// own line, and together the entry measures 1_389_787, 213 bytes under the
// line either side had. Nothing moved off the entry to make room; the new
// headroom is ~8KB. The merged CSS of 100_491 stays under Projects' 101_500.
//
// Raised from 1_390_000 to 1_407_000 for session forks and side chats: the
// entry gains ~17KB for the fork and side-chat store cases, `/side` and `/btw`
// in the composer, the response action row, the sidebar's Fork chat item, the
// forked-from divider, and `session.forked` validation. The side-chat panes and
// floating window stay lazy. The merged ~1_398_100 leaves ~9KB of headroom.
//
// initialCssBytes raised from 100_000 to 101_500 on the same change: side chats
// add ~0.8KB of utility classes, and the merged ~100_650 leaves ~0.85KB.
//
// Main's lines hold when Projects lands on top of session forks, side chats
// and the lazily loaded app frame: together the entry measures 1_391_821 and
// the CSS 101_012.
//
// Raised from 1_407_000 to 1_434_000 for header tabs and tiled chats. Both are
// the app frame: the tab strip paints at first frame, every chat renders
// through the tile grid, and a split tab restored at launch paints its tiles
// at once. Against main at 134581b4 (1_389_170), the tabs measure 1_406_277
// and the tiles 1_424_871; most of the tiles' ~18.6KB is the grid model, its
// stored-state validation and the store wiring. The split-only pieces (divider,
// tile chrome, drop zones) are ~3.9KB, too little to be worth a skeleton in the
// tile the user just split. The headroom is again ~9KB; the CSS of 100_623
// stays under its line.
//
// Raised from 1_434_000 to 1_443_000 for usage limits. Against main at
// b1a4f45c (1_431_240) the entry measures 1_434_484 with the usage slot (/usage,
// the limit tab, the pace warning: ~6.6KB) already loaded lazily. The ~3.2KB
// left must paint with the chat: the limit a chat is held on gates its queue,
// the model-switch divider renders in the transcript, and the composer shows
// the effort a fallback model actually runs. The headroom is again ~8.5KB.
//
// Raised from 1_443_000 to 1_459_000 for the rewritten Browser on top of tabs
// and tiles. The browser host mounts every chat's <webview> page from the app
// frame, the composer carries design marks, and the transcript draws the
// Browser card. Main at 64949712 measures 1_435_466, the rewrite alone
// 1_452_985 on main at b1a4f45c, and the two together 1_457_268, which leaves
// ~1.7KB of headroom.
//
// initialCssBytes raised from 101_500 to 103_500 for the redesigned Browser
// pane: its toolbar, omnibox, loading bar and shared compact composer add ~2.3KB
// of utility classes to the app frame (100_269 before, 102_538 after), leaving
// ~1KB of headroom as past CSS raises have. On main at 64949712 (100_614) the
// two together measure 102_602.
//
// initialCssBytes raised from 103_500 to 105_000 for the image viewers and code
// cards: the floating viewer chrome, zoom toolbar, crop controls and the
// transcript's code and diagram cards add ~1.3KB of utility classes. Tailwind
// emits them into the one stylesheet even though both viewers load lazily, so
// main at 1b21548c (102_602) measures 103_872 with them, leaving ~1.1KB. The
// entry JS stays ~1.3KB under main's.
//
// initialCssBytes raised from 105_000 to 106_000 for the Threads panel: its
// inline approvals and questions and the virtualized thread list add 171 bytes
// of utility classes. Main at f8948cd9 measures 104_889, with them 105_060,
// leaving ~0.9KB.
//
// Raised from 1_459_000 to 1_468_000 for steers and side chats. A pending
// steer paints as the user's bubble with its relative time and take-back
// button (~4.5KB), and a collapsed sidebar keeps the side chat's restore pill
// and its close path (~3KB); both render with the chat. Main measured
// 1_457_268, the steer change 1_461_815 and the side chat change 1_460_242, so
// the two together leave ~3.2KB of headroom.
//
// Raised from 1_434_000 to 1_442_000 for Canvas design mode (05e). After
// merging image imports and the source editor, the entry measures 1_441_307
// against published canvas/integration a778be89e at 1_433_893: +7_414 bytes.
// The switcher paints at first frame, and App's workspace branches, the store's
// Design state and attachment obligations, and the composer's shared-layout
// frame belong to that app frame. The Design home, canvases sidebar, board
// header, chat bootstrap and attached-chats menu stay lazy.
//
// The attached-chats menu lives in the 360 px chat column's header (spec §4);
// the app frame reads which canvas its board shows. The remaining 693 bytes
// of entry headroom is deliberately tight: 05b-05d board work belongs in the
// Canvas chunk. This reconciliation keeps the accepted limit unchanged.
//
// initialCssBytes raised from 101_500 to 103_200 for the Canvas source drawer.
// The Canvas pane alone measures 100_978, already 522 under the old line before
// the drawer, and the drawer's own chrome is ~1_350: the file list, the editor's
// gutter and overlay metrics, the conflict and discard bars, and the build-issue
// list. Trimming its one-off utilities to the shared scale recovered only 42
// bytes, and the panel's layout is what the rest buys. The merged CSS measures
// 102_189. The entry JS of 1_433_651 stays under its own 1_434_000 line,
// because everything the drawer loads is in the lazy Canvas chunks
// (CanvasSourcePanel ~10.7KB, its editor and Prism beyond that). The new
// headroom is ~1KB, in line with past CSS raises.
//
// Lowered from 1_442_000 to 1_388_000 for the Canvas entry bundle diet.
// The entry measured 1_441_899 before and 1_348_029 after moving the Sentry
// renderer SDK behind the automatic-diagnostics preference. The local session
// log and app context stay eager; no first-frame Chat surface moved. Canvas
// feature modules remain outside the entry. The 39_971 bytes of headroom cover
// the remaining Canvas slices without carrying an optional SDK at startup.
//
// Raised from 1_468_000 to 1_486_000 for the design-system primitives: every
// menu, popover and tooltip now positions through @floating-ui/react (~23.5KB
// minified for the parts used), replacing the hand-rolled popover maths. The
// header, sidebar and composer render tooltips and popovers at first frame, so
// it cannot load lazily. ui/design-system at 350127115 measures 1_457_791, with
// the primitives 1_482_569, leaving ~3.4KB.
//
// initialCssBytes raised from 106_000 to 110_000 for Profile and Remote setup.
// Their JavaScript stays in the lazy Settings chunk, while Tailwind collects
// their layout, state and heatmap utilities into the entry stylesheet. The
// production build measures 108_631 bytes, leaving ~1.3KB of headroom. The
// Remote browser build compiles its own stylesheet (remote-web/vite.config.ts),
// so its pairing screens do not count here.
//
// Raised from 1_486_000 to 1_490_000 for streamed agent transcripts. The store
// ingests a subagent's streamed transcript and merges it with saved history,
// and the bridge validates the new child events, so both sit on the entry; the
// browser pane hands the keyboard back after an agent's click. The preview
// window moved off the entry on the same branch. Main at a026a2b1 measures
// 1_483_901 and the branch 1_486_133, leaving ~3.9KB.
//
// Raised from 1_490_000 to 1_500_000 for the renderer-efficiency round-2
// landing: incremental feed projection wiring in the agent panes and Mission
// Control, and the per-spawn wave monitor comparison, measure ~0.5KB over the
// old line. The logic sits in the chat and pane surfaces that paint at first
// frame, so none of it can move off the entry — and the line left no slack at
// all, so the next feature of any size would have tripped it regardless. A
// bundle-diet pass is the documented follow-up. Headroom above the merged
// ~1_490_470 is ~9.5KB, in line with past raises.
//
// Raised from 1_500_000 to 1_504_000 for pull request links opening in the
// utility pane. The transcript's anchors intercept clicks at first frame, so
// the link-actions provider, its menu, the pull-request link routing and the
// pane's utility-tab validation all sit on the entry (~7.6KB measured against
// main at e1fe545d4, 1_487_035); the pull request workspace itself stays lazy.
//
// Raised from 1_504_000 to 1_508_000 for workspace reordering. Main at
// 52fa1af72 measures 1_498_770 and this branch 1_503_452 after the session
// hover card moved into its own deferred chunk. The remaining entry cost is
// the sidebar's direct-manipulation reordering: workspace rows paint at first
// frame and the grip must capture the pointer as soon as it is pressed. The
// raise leaves ~4.5KB, in line with the earlier sidebar primitives.
//
// Raised from 1_508_000 to 1_528_000 across two first-frame features. The
// project chat paints transcript rows at first frame (agent notice bubble and
// fold, spawn card, plain project tool rows and labels, approval fold), and
// worktree lifecycle cleanup paints composer start-in and worktree rows with
// the app frame while automatic cleanup watches active workspace ownership in
// the entry store. The scan, Git safety proof, settings pane, deletion
// workflow, agents panel, and project tab bar stay lazy. The merged entry
// measures 1_524_086, leaving ~3.9KB in line with the sidebar primitives.
// initialCssBytes raised from 110_000 to 113_000 for token-driven UI font
// scaling: replacing #root CSS zoom with integer-snapped --font-size-*,
// --line-height-*, and --size-* custom properties adds ~1.0KB of baseline
// :root defaults in src/index.css plus ~1.3KB across Tailwind's compiled type,
// control, and icon utilities. The production build measures 112_038 bytes,
// leaving ~1KB of headroom, in line with past CSS raises.
//
// initialCssBytes raised from 113_000 to 118_500 for Library, Document/Sheet
// studios, unified Memory, and Personalisation settings: their JavaScript
// stays in lazy chunks (entry JS measures 1_521_310, under the 1_528_000 line
// after keeping ChatArtifactCard lazy), while Tailwind emits their shared
// layout, typography, spreadsheet, and gallery utilities into the one entry
// stylesheet. The production build measures 117_117 bytes, leaving ~1.4KB of
// headroom, in line with past CSS raises.
//
// initialCssBytes raised from 118_500 to 120_000 for the chat reading pass:
// the inline-code chip, path-first list items, file chips, the composer's site
// marks, the plan step marks and the layout utilities of the inset panel,
// changes row and link preview card (~2.2KB over main's 117_117). The GitHub
// mark reuses its favicon as a mask instead of an inlined SVG. The build
// measures 119_279 bytes, leaving ~0.7KB of headroom.
//
// Raised from 1_528_000 to 1_536_000 for the tool-call rows pass. The universal
// PR watcher (#854) moved the entry from 1_522_180 to 1_527_142, leaving ~0.9KB.
// This pass adds ~3.8KB that the collapsed rows paint at first frame: labels
// for the Library, secret, Auto-fix PR and approval tools, the folding of
// routine lookup runs, and folding a failed call into its retry. What a row
// shows once opened stays lazy (the toolDetail and webCardBodies chunks). The
// build measures 1_530_936, leaving ~5KB of headroom.
//
// Raised to 1_536_000 and 122_000 for the icon refresh (#855) landing with the
// dense Library, PR link cards and plan card: the redrawn icons and the
// spinner's highlight paint at first frame. The build measures 1_531_708 and
// 121_044 bytes, leaving ~4KB and ~1KB of headroom.
//
// Raised to 1_548_000 when main's icon refresh, PR link cards and plan card
// met the Projects tool rows, inline prompts and Auto-fix PR labels: each line
// fit its own budget, together they paint ~7KB more at first frame. The build
// measures 1_542_715, leaving ~5KB of headroom.
//
// Raised from 1_548_000 to 1_556_000 after main's inline tool-image strip
// (#908, 7e8ebb4c7) moved the entry from 1_543_546 (#907) to 1_548_319 (319
// bytes over the old line) and this branch adds ~513 bytes of entry wiring
// (ImportSessionPalette, nativeSessionImport, and libraryClient stay lazy).
// The merged build measures 1_548_832 bytes, leaving ~7.2KB of headroom.
//
// Raised from 1_556_000 to 1_560_000 on 2026-12-20 for Needs You (#919).
// Main (#910, 2ecf77048) measures 1_555_027. The list loads lazily with the
// question and approval cards it reuses (~13.5KB off the entry). What stays on
// the entry is ~1.4KB: the store's needsYou slice, the sidebar row's count
// badge and the settleNeedsYou command. The merged build measures 1_556_446,
// leaving ~3.5KB of headroom.
//
// Raised from 1_560_000 to 1_564_000 on 2026-12-22 for Attach from Library.
// Main (#934, aeb081a6e) measures 1_558_490. The picker, the attached files'
// cards and the Library page all load lazily. What stays on the entry is ~2KB:
// carrying pinned versions through sending, queueing and new chats, checking
// the files before a send, and the grid and list icons, which share a module
// with the panel icons. The build measures 1_560_539, leaving ~3.5KB of headroom.
//
// Raised from 1_560_000 to 1_566_000 for tagging DROIDEX's own tools with "@":
// the integration branch measured 1_559_950, 50 bytes under the line. The five
// menu rows, the words a tag travels as and its chip in a sent message add
// ~2.2KB that the composer and the transcript paint at first frame. The build
// measures 1_562_145, leaving ~3.9KB of headroom.
//
// Raised from 1_566_000 to 1_581_000 on 2026-12-23 for the composer's cards and
// image rows, merged with the "@" tools above. Every viewer, the pasted-text
// dialog and the crop tool load on first open. What stays on the entry is what
// the composer and the transcript draw at first frame: the image row (~2KB),
// the pasted-text card and its parsing (~2KB), the shared cards, their file
// icons and the row chips, and the steps that send, queue and give back each
// part of a prompt. Main (6589e9814) measures 1_562_281 and the merged build
// 1_576_715, leaving ~4.3KB of headroom.
//
// initialCssBytes raised from 122_000 to 123_500 on the same merge: main stood
// at 121_841, 159 bytes under the line, and the cards and image rows add ~690
// bytes. The merged build measures 122_527, leaving ~1KB of headroom.
//
// Raised from 1_581_000 to 1_588_000 and from 123_500 to 128_000 on 2026-12-25
// for Bot's screens, on top of the cards above. The chat, the welcome, the
// sidebar's row and usage rings and bots.css all load on their own. What stays
// on the entry is ~8KB of wiring spread over some twenty files: whether Bot's
// chat fills the main pane, links to things in the app, Library tags in a
// message, how a message from Bot is told apart and the dialog frame. The CSS is
// the Tailwind utilities of those screens, which go into the one stylesheet
// however lazily their code loads. The build measures 1_584_739 and 126_442,
// leaving ~3.3KB and ~1.6KB of headroom.
//
// Raised from 1_588_000 to 1_600_000 on 2026-12-25 for one definition per
// harness. Main (1546fd3db) measures 1_586_081, 1.9KB under the line. The
// pickers read the definitions at first frame, and an entry holds what the
// sidecar needs to run the harness too, so that a harness is one place to edit.
// This build measures 1_592_518. A harness adds 1.5 to 3KB with its icon, which
// leaves room for two or three more.
const BUDGETS = {
  initialRendererJsBytes: 1_600_000,
  initialCssBytes: 128_000,
  largestLazyChunkBytes: 700_000,
  duplicatePackageMaxBytes: 120_000,
};

const WORKER_SUFFIX = '.worker.';
const PACKAGE_MARKERS = [
  ['framer-motion', 'framer-motion'],
  ['react-markdown', 'react-markdown'],
  ['@sentry/electron', '@sentry/electron'],
  ['prism-react-renderer', 'prism-react-renderer'],
  ['prismjs', 'prismjs/prism'],
];

const root = process.cwd();
const distDir = join(root, 'dist');
const assetsDir = join(distDir, 'assets');

function readEntryAssets() {
  const html = readFileSync(join(distDir, 'index.html'), 'utf8');
  const scriptMatch = html.match(/<script[^>]+src="\.\/assets\/([^"]+\.js)"/);
  const cssMatch = html.match(/<link[^>]+href="\.\/assets\/([^"]+\.css)"/);
  if (!scriptMatch || !cssMatch) {
    throw new Error('Could not resolve renderer entry assets from dist/index.html.');
  }
  return {
    entryJs: join(assetsDir, scriptMatch[1]),
    entryCss: join(assetsDir, cssMatch[1]),
  };
}

function listJsChunks() {
  return readdirSync(assetsDir)
    .filter((name) => name.endsWith('.js'))
    .map((name) => join(assetsDir, name));
}

function bytes(path) {
  return statSync(path).size;
}

function findDuplicatePackages(chunks) {
  const violations = [];
  for (const [label, marker] of PACKAGE_MARKERS) {
    const hits = chunks.filter((chunk) => readFileSync(chunk, 'utf8').includes(marker));
    if (hits.length <= 1) continue;
    const totalBytes = hits.reduce((sum, chunk) => sum + bytes(chunk), 0);
    if (totalBytes > BUDGETS.duplicatePackageMaxBytes) {
      violations.push(
        `${label} appears in ${String(hits.length)} chunks (${String(totalBytes)} bytes total, budget ${String(BUDGETS.duplicatePackageMaxBytes)})`,
      );
    }
  }
  return violations;
}

function main() {
  const { entryJs, entryCss } = readEntryAssets();
  const entryJsBytes = bytes(entryJs);
  const entryCssBytes = bytes(entryCss);

  const lazyChunks = listJsChunks().filter(
    (chunk) => chunk !== entryJs && !chunk.includes(WORKER_SUFFIX),
  );
  const largestLazy = lazyChunks.reduce(
    (max, chunk) => Math.max(max, bytes(chunk)),
    0,
  );

  const violations = [];
  if (entryJsBytes > BUDGETS.initialRendererJsBytes) {
    violations.push(
      `initial renderer JS ${String(entryJsBytes)} bytes exceeds ${String(BUDGETS.initialRendererJsBytes)} (${entryJs})`,
    );
  }
  if (entryCssBytes > BUDGETS.initialCssBytes) {
    violations.push(
      `initial CSS ${String(entryCssBytes)} bytes exceeds ${String(BUDGETS.initialCssBytes)} (${entryCss})`,
    );
  }
  if (largestLazy > BUDGETS.largestLazyChunkBytes) {
    violations.push(
      `largest lazy chunk ${String(largestLazy)} bytes exceeds ${String(BUDGETS.largestLazyChunkBytes)}`,
    );
  }
  violations.push(...findDuplicatePackages(listJsChunks()));

  if (violations.length > 0) {
    console.error('Bundle budget check failed:\n' + violations.join('\n'));
    process.exit(1);
  }

  console.log(
    [
      `Initial renderer JS: ${String(entryJsBytes)} bytes (budget ${String(BUDGETS.initialRendererJsBytes)})`,
      `Initial CSS: ${String(entryCssBytes)} bytes (budget ${String(BUDGETS.initialCssBytes)})`,
      `Largest lazy chunk: ${String(largestLazy)} bytes (budget ${String(BUDGETS.largestLazyChunkBytes)})`,
      'Duplicate dependency scan: ok',
    ].join('\n'),
  );
}

main();

/** @type {import('tailwindcss').Config} */
// Wrap each themed CSS variable so Tailwind's `/opacity` modifiers resolve to a
// valid color. Without this, `border-divider/40` emits an invalid value and
// border-color falls back to currentColor (producing bright/white borders).
const v = (name) => `color-mix(in srgb, var(${name}) calc(<alpha-value> * 100%), transparent)`;

// Control and icon sizes from docs/design-system/tokens.json. They follow the
// Spacing setting, through deriveUiSizeTokens().
const sizes = {
  'control-sm': 'var(--size-control-sm)',
  'control-md': 'var(--size-control-md)',
  'control-lg': 'var(--size-control-lg)',
  'control-touch': 'var(--size-control-touch)',
  'icon-sm': 'var(--size-icon-sm)',
  'icon-md': 'var(--size-icon-md)',
  'icon-lg': 'var(--size-icon-lg)',
};

const sheetHeight = 'min(88dvh, 720px, calc(var(--app-height, 100dvh) - 32px))';

export default {
  future: { hoverOnlyWhenSupported: true },
  content: [
    './index.html',
    './src/**/*.{js,ts,jsx,tsx}',
    // Plain CSS for the effort slider's shadow root, not Tailwind markup.
    '!./src/components/effortSlider/effortSliderStyles.ts',
  ],
  // applyTheme marks <html data-theme="dark|light"> from the applied canvas.
  darkMode: ['selector', '[data-theme="dark"]'],
  theme: {
    // The design-system radius scale replaces Tailwind's; there is no bare
    // `rounded`. Off-scale radii stay arbitrary values (`rounded-[2px]`).
    borderRadius: {
      none: '0px',
      xs: '4px',
      sm: '6px',
      md: '8px',
      lg: '12px',
      xl: '16px',
      '2xl': '24px',
      full: '9999px',
    },
    extend: {
      // Windows too short for the sidebar's announcement art and a readable
      // chat list at once (the Electron minimum is 600px tall).
      // `phone` and `can-hover` repeat PHONE_QUERY and the inverse of
      // TOUCH_QUERY (src/hooks/useViewportLayout.ts): the phone arrangement,
      // and a hover-only rest state such as `can-hover:opacity-0`.
      screens: {
        short: { raw: '(max-height: 720px)' },
        phone: { raw: '(max-width: 639px), (hover: none) and (max-height: 500px)' },
        'can-hover': { raw: '(hover: hover)' },
      },
      // Names follow docs/design-system (README "Naming"). Text colours read
      // `text-primary`/`text-secondary`/`text-muted`; `text` is the same colour
      // for fills and rings (`bg-text`, `ring-text`).
      colors: {
        bg: v('--bg'),
        surface: v('--surface'),
        elevated: v('--elevated'),
        field: v('--field'),
        active: v('--active'),
        raised: v('--raised'),
        'raised-hover': v('--raised-hover'),
        'raised-pressed': v('--raised-pressed'),
        code: v('--code-bg'),
        'prompt-bubble': v('--prompt-bubble-bg'),
        sidebar: v('--sidebar'),
        divider: v('--divider'),
        'divider-strong': v('--divider-strong'),
        scrim: v('--scrim'),
        text: v('--text'),
        primary: v('--text'),
        secondary: v('--text-secondary'),
        muted: v('--text-muted'),
        quiet: v('--text-quiet'),
        accent: v('--accent'),
        link: v('--link'),
        skill: v('--skill'),
        'visualize-mark': v('--visualize-mark'),
        ultra: v('--ultra'),
        success: v('--success'),
        'success-soft': v('--success-soft'),
        warning: v('--warning'),
        'warning-soft': v('--warning-soft'),
        danger: v('--danger'),
        'danger-soft': v('--danger-soft'),
        asking: v('--asking'),
        'focus-ring': v('--focus-ring'),
        update: v('--update'),
        'update-hover': v('--update-hover'),
        'on-update': v('--on-update'),
        'qr-tile': v('--qr-tile'),
        selection: v('--selection'),
        'on-selection': v('--on-selection'),
        'presence-crimson': v('--presence-crimson'),
        'presence-green': v('--presence-green'),
        'presence-blue': v('--presence-blue'),
        'presence-violet': v('--presence-violet'),
        'presence-amber': v('--presence-amber'),
        'presence-teal': v('--presence-teal'),
        'on-presence': v('--on-presence'),
        'brand-ink': v('--brand-ink'),
        'brand-paper': v('--brand-paper'),
        'brand-orange': v('--brand-orange'),
      },
      // Floating surfaces take their cast and their faint edge ring from the
      // theme (see deriveThemeTokens). A fixed `shadow-black/50` reads as a
      // grey smudge on a paper canvas. These replace Tailwind's `sm`/`lg`.
      boxShadow: {
        sm: 'var(--shadow-sm)',
        lg: 'var(--shadow-lg)',
        'focus-update': 'var(--shadow-focus-update)',
      },
      // The design-system type scale (docs/design-system/README.md "Type"):
      // one class sets size, line height, tracking and weight. All sizes and
      // line heights come from deriveTypeTokens() so the Appearance UI size
      // scales typography cleanly without CSS zoom subpixel distortion.
      // The macOS system face already tracks itself for its size, so text people
      // read (16px and below) adds none: tightening it again crowds the letters.
      // Families stay separate: `wordmark` pairs with `font-pixel`, `code` and
      // `code-sm` with `font-mono`, and `overline` with `uppercase`.
      fontSize: {
        // The first-run setup's welcome and step titles (rules.md "Type").
        hero: [
          'var(--font-size-hero)',
          { lineHeight: 'var(--line-height-hero)', letterSpacing: '-0.035em', fontWeight: '400' },
        ],
        wordmark: [
          'var(--font-size-wordmark)',
          {
            lineHeight: 'var(--line-height-wordmark)',
            letterSpacing: '-0.04em',
            fontWeight: '400',
          },
        ],
        headline: [
          'var(--font-size-headline)',
          {
            lineHeight: 'var(--line-height-headline)',
            letterSpacing: '-0.025em',
            fontWeight: '500',
          },
        ],
        display: [
          'var(--font-size-display)',
          { lineHeight: 'var(--line-height-display)', letterSpacing: '-0.48px', fontWeight: '600' },
        ],
        title: [
          'var(--font-size-title)',
          { lineHeight: 'var(--line-height-title)', letterSpacing: '-0.44px', fontWeight: '600' },
        ],
        heading: [
          'var(--font-size-heading)',
          { lineHeight: 'var(--line-height-heading)', letterSpacing: '-0.27px', fontWeight: '600' },
        ],
        subheading: [
          'var(--font-size-subheading)',
          {
            lineHeight: 'var(--line-height-subheading)',
            letterSpacing: '-0.16px',
            fontWeight: '600',
          },
        ],
        prose: [
          'var(--font-size-prose)',
          { lineHeight: 'var(--line-height-prose)', letterSpacing: '0px', fontWeight: '400' },
        ],
        'body-lg': [
          'var(--font-size-body-lg)',
          { lineHeight: 'var(--line-height-body-lg)', letterSpacing: '0px', fontWeight: '400' },
        ],
        body: [
          'var(--font-size-body)',
          { lineHeight: 'var(--line-height-body)', letterSpacing: '0px', fontWeight: '400' },
        ],
        'body-strong': [
          'var(--font-size-body)',
          { lineHeight: 'var(--line-height-body)', letterSpacing: '0px', fontWeight: '500' },
        ],
        label: [
          'var(--font-size-label)',
          { lineHeight: 'var(--line-height-label)', letterSpacing: '0px', fontWeight: '500' },
        ],
        caption: [
          'var(--font-size-caption)',
          { lineHeight: 'var(--line-height-caption)', letterSpacing: '0px', fontWeight: '400' },
        ],
        overline: [
          'var(--font-size-overline)',
          { lineHeight: 'var(--line-height-overline)', letterSpacing: '0.8px', fontWeight: '500' },
        ],
        // Follows the Appearance code size (12px by default, 18px leading).
        code: [
          'var(--code-font-size)',
          { lineHeight: '1.5', letterSpacing: '0px', fontWeight: '400' },
        ],
        'code-sm': [
          'var(--font-size-code-sm)',
          { lineHeight: 'var(--line-height-code-sm)', letterSpacing: '0px', fontWeight: '400' },
        ],
        // Temporary Mission Control density exception, documented in
        // docs/design-system/rules.md. The aliases are size-only so browser-normal
        // line height stays pixel-identical where the legacy markup did not set
        // one; explicit line-height cases use the semantic type styles above.
        'mission-meta': 'var(--font-size-caption)',
        'mission-label': 'var(--font-size-label)',
        'mission-body': 'var(--font-size-body)',
        'mission-title': 'var(--font-size-body-lg)',
        'mission-detail': 'var(--font-size-subheading)',
      },
      letterSpacing: {
        // Mission panel headers and the collapsed rail's vertical label.
        panel: '0.09em',
        rail: '0.15em',
      },
      spacing: {
        // Optically centres spec-list bullets on their first line.
        bullet: '7px',
      },
      // A bottom sheet's tallest (ui/Sheet): a strip of page stays visible above
      // it, and above the on-screen keyboard (--app-height, visibleViewport.ts).
      // A `tall` sheet holds that height (h-sheet).
      // `remote-setup` is the Remote setup card's one height on every step
      // (the smallest on the 4px grid that holds its first step), which the
      // card's form area keeps as a minimum where the preview stacks above it.
      height: { ...sizes, 'dialog-expanded': '82vh', sheet: sheetHeight, 'remote-setup': '392px' },
      // The sidebar projects block shares a short window with the session
      // list (`max-h-projects`); landscape phones halve its share.
      maxHeight: { sheet: sheetHeight, projects: '40%', 'projects-short': '25%' },
      // The fixed shell columns (rules.md "Sizes"): `w-sidebar`, the phone's
      // navigation drawer, the floating context panel the chat insets its
      // content for and the pull-request inbox, plus the transcript's media and
      // browser cards.
      width: {
        ...sizes,
        sidebar: '280px',
        drawer: 'min(320px, 85vw)',
        'context-panel': '312px',
        'chat-card': '360px',
        'pr-inbox': '360px',
        'mission-rail': '248px',
        'mission-context': '272px',
      },
      // Dialog and palette widths (rules.md "Sizes"), for ui/Dialog and
      // PaletteShell, the transcript's reading column and the composer that
      // aligns its text to it (the column plus the composer's own 22px text
      // inset on each side), the share of the column a prompt bubble may take,
      // and the two page measures ui/Page centres its column at (rules.md
      // "Frame"). A chat card (usage meters) keeps a measure of its own, so it
      // reads as a card in the column and fills a narrow panel.
      maxWidth: {
        transcript: '46rem',
        composer: 'calc(46rem + 44px)',
        bubble: '70%',
        'chat-card': '35rem',
        'page-reading': '672px',
        'page-wide': '960px',
        'dialog-confirm': '440px',
        'dialog-form': '560px',
        'dialog-content': '720px',
        'dialog-expanded': '768px',
        'dialog-full': '1152px',
        palette: '576px',
      },
      size: sizes,
      minHeight: { ...sizes, 'remote-setup': '392px' },
      minWidth: sizes,
      // Interaction values from feel.md and the README's states: the 0.97
      // button press, the 1.5px ring (focus, invalid fields), the motion
      // durations and the smooth-out curve for anything that moves or opens.
      scale: { 97: '0.97' },
      // The browser preview card's box, where the page picture is fitted, a
      // canvas tile, whose frame picture is cut to the same shape, and a kit's
      // thumbnail in the design-system picker and chip.
      aspectRatio: { browser: '16 / 10', tile: '16 / 10', kit: '5 / 2' },
      ringWidth: { 1.5: '1.5px' },
      transitionDuration: { quick: 'var(--duration-quick)', fast: 'var(--duration-fast)' },
      transitionTimingFunction: { 'smooth-out': 'var(--ease-smooth-out)' },
      // Floating layers stack popovers < dialogs < toasts < tooltips.
      zIndex: {
        popover: '1000',
        dialog: '1100',
        toast: '1200',
        tooltip: '1300',
      },
      fontFamily: {
        // The Appearance font (applyTheme's --ui-font-family), which defaults
        // to the system face so macOS switches SF Pro Text/Display optically.
        sans: ['var(--ui-font-family)'],
        pixel: ['Silkscreen', '"JetBrains Mono"', 'monospace'],
        // Native mono stack first: ui-monospace resolves to SF Mono on macOS,
        // matching what dev tools render; the bundled JetBrains Mono webfont
        // stays ahead only of Chromium's default `monospace` (Courier), which
        // is what made diff counts and gutters look off.
        mono: [
          'ui-monospace',
          'SFMono-Regular',
          '"SF Mono"',
          'Menlo',
          'Consolas',
          '"Liberation Mono"',
          '"JetBrains Mono"',
          'monospace',
        ],
      },
      animation: {
        'fade-in': 'fadeIn 0.2s ease-out',
        // A wait that ends quickly never shows.
        'fade-in-late': 'fadeIn 0.2s ease-out 0.4s both',
        'spin-slow': 'spin 1.8s linear infinite',
        breathe: 'breathe 2.4s ease-in-out infinite',
      },
      keyframes: {
        breathe: {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.55' },
        },
        fadeIn: {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
      },
    },
  },
  // Tailwind's scanner also sees prose, test data, and negated JS identifiers.
  // These exact utilities have no markup consumers.
  blocklist: [
    '!absolute',
    '!filter',
    '!fixed',
    '!grid',
    '!hidden',
    '!inline',
    '!relative',
    '!resize',
    '!visible',
    'antialiased',
    'blur-md',
    'collapse',
    'filter',
    'grayscale',
    'inline',
    'lowercase',
    'min-w-3',
    'overline',
    'p-7',
    'resize',
    'ring',
    'shadow',
    'shadow-md',
    'static',
    'table',
    'transform',
    'visible',
  ],
  // Unused families also register defaults for every element and ::backdrop.
  corePlugins: {
    borderSpacing: false,
    container: false,
    contain: false,
    scrollSnapType: false,
    // index.css keeps their only used utilities, tabular-nums and touch-none.
    fontVariantNumeric: false,
    touchAction: false,
  },
  plugins: [
    ({ addUtilities }) => {
      addUtilities({
        '.vertical-rl': { writingMode: 'vertical-rl' },
        // Clear a phone's notch, rounded corners and home indicator. index.css
        // overrides an edge through its --safe-* variable (the keyboard zeroes
        // the bottom one).
        '.pt-safe': { paddingTop: 'var(--safe-top, env(safe-area-inset-top))' },
        '.pb-safe': { paddingBottom: 'var(--safe-bottom, env(safe-area-inset-bottom))' },
        '.pl-safe': { paddingLeft: 'var(--safe-left, env(safe-area-inset-left))' },
        '.pr-safe': { paddingRight: 'var(--safe-right, env(safe-area-inset-right))' },
      });
    },
  ],
};

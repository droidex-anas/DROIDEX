// What Droid's visualize skill promises a `<droid-visualization>`: `--vis-*`
// colours, `vis-*` classes, tooltips and `window.vis` for charts made with D3.
// The names are Droid's; the look is DROIDEX's, from the App theme colours.

const D3_SOURCE = 'https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js';

// Hue, and the lightness on a light and on a dark surface, for slots 2 to 9.
// Slot 1 is the accent. In this order neighbours stay apart for colour-blind
// readers too, and slots 2 and 3 stay apart from the accent of every theme.
const SERIES = [
  [185, 0.62, 0.69],
  [95, 0.62, 0.56],
  [300, 0.55, 0.59],
  [25, 0.5, 0.55],
  [250, 0.62, 0.61],
  [60, 0.54, 0.65],
  [345, 0.62, 0.55],
  [145, 0.62, 0.55],
];

const seriesColors = SERIES.map(
  ([hue, onLight, onDark], index) =>
    `--vis-slot-${String(index + 2)}: light-dark(oklch(${String(onLight)} 0.13 ${String(hue)}), oklch(${String(onDark)} 0.12 ${String(hue)}));`,
).join('\n  ');

const rampColors = [20, 40, 60, 80, 100]
  .map(
    (share, index) =>
      `--vis-accent-${String(index + 1)}: color-mix(in oklab, var(--app-accent) ${String(share)}%, var(--app-surface));`,
  )
  .join('\n  ');

const slotClasses = Array.from({ length: 12 }, (_, index) => {
  const slot = String(index + 1);
  return `.vis-fill-${slot} { fill: var(--vis-slot-${slot}); } .vis-stroke-${slot} { stroke: var(--vis-slot-${slot}); } .vis-bg-${slot} { background: var(--vis-slot-${slot}); }`;
}).join('\n');

export const DROID_KIT_STYLES = `
:root {
  --vis-text: var(--app-foreground);
  --vis-text-secondary: var(--app-muted);
  --vis-text-tertiary: color-mix(in oklab, var(--app-foreground) 62%, var(--app-background));
  --vis-surface: var(--app-surface);
  --vis-surface-raised: color-mix(in oklab, var(--app-foreground) 7%, var(--app-surface));
  --vis-hover: color-mix(in srgb, var(--app-foreground) 9%, transparent);
  --vis-border: var(--app-border);
  --vis-border-inner: var(--app-border);
  --vis-border-strong: color-mix(in oklab, var(--app-foreground) 30%, var(--app-surface));
  --vis-accent: var(--app-accent);
  /* Black on a light accent, white on a dark one. */
  --vis-accent-ink: oklch(from var(--app-accent) calc((0.62 - l) * 100) 0 0);
  --vis-code-bg: color-mix(in srgb, var(--app-foreground) 7%, transparent);
  --vis-success: var(--app-success);
  --vis-warning: var(--app-warning);
  --vis-error: var(--app-danger);
  --vis-rest: color-mix(in oklab, var(--app-foreground) 30%, var(--app-surface));
  --vis-font-sans: system-ui, sans-serif;
  --vis-slot-1: var(--app-accent);
  ${seriesColors}
  --vis-slot-10: color-mix(in oklab, var(--app-foreground) 45%, var(--app-surface));
  --vis-slot-11: var(--app-danger);
  --vis-slot-12: var(--app-success);
  ${rampColors}
}
droid-visualization { display: block; font-size: 14px; line-height: 1.5; }
:where(droid-visualization) :where(h1, h2, h3, h4, p, ul, ol, figure) { margin: 0; }
:where(droid-visualization) :where(h1, h2, h3, h4) { font-size: 15px; font-weight: 500; }
:where(droid-visualization) :where(b, strong) { font-weight: 500; }
droid-visualization :where(svg) { display: inline; vertical-align: middle; }
/* Without a colour of its own, SVG text is black, which a dark card hides. */
:where(droid-visualization svg:not([fill])) { fill: currentColor; }
:where(.vis-card) { min-width: 0; padding: 16px; border-radius: 12px; background: var(--vis-surface); }
:where(.vis-card .vis-card) { background: var(--vis-surface-raised); }
:where(.vis-card > * + *) { margin-top: 8px; }
:where(.vis-stack) { display: flex; flex-direction: column; gap: 8px; }
:where(.vis-stack > *) { min-width: 0; }
:where(.vis-stack > .vis-badge) { align-self: start; }
:where(.vis-row) { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
:where(.vis-grid) { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(160px, 100%), 1fr)); gap: 12px; }
:where(.vis-title) { color: var(--vis-text); font-size: 15px; font-weight: 500; }
:where(.vis-subtitle, .vis-kpi-label) { color: var(--vis-text-secondary); font-size: 13px; }
:where(.vis-title + .vis-subtitle) { margin-top: 2px; }
:where(.vis-card > .vis-subtitle + *) { margin-top: 12px; }
:where(.vis-muted) { color: var(--vis-text-secondary); }
:where(.vis-faint) { color: var(--vis-text-tertiary); }
:where(.vis-num) { font-variant-numeric: tabular-nums; }
:where(.vis-kpi-value) { font-size: 28px; font-weight: 500; line-height: 1.25; font-variant-numeric: tabular-nums; }
:where(.vis-kpi-label + *, .vis-kpi-value + *) { margin-top: 4px; }
:where(.vis-kpi-value + *) { font-size: 13px; }
:where(.vis-up) { color: var(--vis-success); }
:where(.vis-down) { color: var(--vis-error); }
.vis-chart { display: block; overflow: visible; color: var(--vis-text-secondary); font-size: 12px; }
.vis-axis { color: var(--vis-text-secondary); font: inherit; font-variant-numeric: tabular-nums; }
.vis-axis .domain { stroke: var(--vis-border-strong); }
:is(.vis-axis, .vis-gridlines) line, .vis-gridline { stroke: var(--vis-border-inner); }
.vis-gridlines .domain { display: none; }
:where(.vis-legend) { display: flex; flex-wrap: wrap; gap: 4px 16px; margin-top: 12px; color: var(--vis-text-secondary); font-size: 13px; }
:where(.vis-legend-item) { display: inline-flex; align-items: center; gap: 6px; }
:where(.vis-swatch) { flex: none; width: 8px; height: 8px; border-radius: 2px; background: var(--swatch, var(--vis-slot-1)); }
:where(.vis-table) { width: 100%; border-collapse: collapse; font-size: 13px; }
:where(.vis-table) :where(th, td) { padding: 8px 12px 8px 0; text-align: start; vertical-align: top; }
:where(.vis-table) :where(tr + tr > *, thead + tbody > tr > *) { border-top: 1px solid var(--vis-border-inner); }
:where(.vis-table) :where(tr > :last-child) { padding-right: 0; }
.vis-table .vis-num { text-align: end; }
:where(.vis-table th) { color: var(--vis-text-secondary); font-weight: 400; }
:where(.vis-badge) { --badge: var(--vis-text); display: inline-block; padding: 2px 8px; border-radius: 99px; background: color-mix(in srgb, var(--badge) 12%, transparent); color: var(--badge); font-size: 12px; line-height: 16px; white-space: nowrap; }
.vis-badge-success { --badge: var(--vis-success); }
.vis-badge-warning { --badge: var(--vis-warning); }
.vis-badge-error { --badge: var(--vis-error); }
.vis-node { rx: 8px; fill: var(--vis-surface-raised); stroke: var(--vis-border-strong); }
.vis-node-active { fill: color-mix(in oklab, var(--vis-accent) 14%, var(--vis-surface)); stroke: var(--vis-accent); }
.vis-node-optional, .vis-edge-optional { stroke-dasharray: 4 3; }
.vis-node-label { fill: var(--vis-text); font-size: 13px; }
.vis-edge { fill: none; stroke: var(--vis-text-tertiary); }
.vis-edge-primary { fill: none; stroke: var(--vis-accent); }
.vis-edge-label { fill: var(--vis-text-secondary); font-size: 12px; }
.vis-arrowhead { fill: var(--vis-text-tertiary); }
:where(.vis-empty) { padding: 24px 16px; color: var(--vis-text-secondary); font-size: 13px; text-align: center; }
.vis-tooltip { position: fixed; z-index: 10; width: max-content; max-width: min(280px, 100%); padding: 6px 10px; border-radius: 8px; background: var(--app-foreground); color: var(--app-background); font-size: 12px; line-height: 16px; white-space: pre-line; pointer-events: none; }
${slotClasses}
`;

export const DROID_KIT_SCRIPT = String.raw`
(() => {
  // A selector, an element or a D3 selection.
  const elementOf = (target) => {
    const element = typeof target === 'string'
      ? document.querySelector(target)
      : target instanceof Element ? target : target?.node?.();
    if (!element) throw new Error('No element matches ' + String(target) + '.');
    return element;
  };
  const width = (target) => {
    const element = elementOf(target);
    const { paddingLeft, paddingRight } = getComputedStyle(element);
    // Not the bounding box, which is smaller when the frame zooms out to fit.
    return Math.max(0, element.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight));
  };

  const color = (slot) => 'var(--vis-slot-' + slot + ')';
  const pixel = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  // The colour as it looks on a card, for code that cannot read a CSS variable.
  const literal = (value) => {
    const probe = document.documentElement.appendChild(document.createElement('i'));
    for (const paint of ['var(--app-surface)', value]) {
      probe.style.color = paint;
      pixel.fillStyle = getComputedStyle(probe).color;
      pixel.fillRect(0, 0, 1, 1);
    }
    probe.remove();
    const [red, green, blue] = pixel.getImageData(0, 0, 1, 1).data;
    return '#' + [red, green, blue].map((part) => part.toString(16).padStart(2, '0')).join('');
  };
  const token = (name) => literal('var(' + (name.startsWith('--') ? name : '--vis-' + name) + ')');
  const ramp = (count) => Array.from({ length: count }, (_, index) => {
    const share = count > 1 ? 20 + (80 * index) / (count - 1) : 100;
    return literal('color-mix(in oklab, var(--app-accent) ' + share + '%, var(--app-surface))');
  });
  const highlight = (isMatch, { slot = 1, rest = 'var(--vis-rest)' } = {}) =>
    (datum, index) => (isMatch(datum, index) ? color(slot) : rest);

  const formatter = (options) => {
    const numbers = new Intl.NumberFormat(undefined, options);
    return (value) => numbers.format(value);
  };
  const format = {
    number: formatter({ maximumFractionDigits: 2 }),
    compact: formatter({ notation: 'compact', maximumSignificantDigits: 3 }),
    percent: formatter({ style: 'percent', maximumFractionDigits: 1 }),
  };
  const ticks = (length, spacing = 80) => Math.max(2, Math.floor(length / spacing));

  const plot = (target, options = {}) => {
    const element = elementOf(target);
    const margin = { top: 8, right: 8, bottom: 24, left: 40, ...options.margin };
    const full = { width: width(element), height: options.height ?? 240 };
    element.replaceChildren();
    const svg = d3.select(element).append('svg')
      .attr('class', 'vis-chart')
      .attr('width', full.width)
      .attr('height', full.height)
      .attr('viewBox', '0 0 ' + full.width + ' ' + full.height);
    return {
      svg,
      g: svg.append('g').attr('transform', 'translate(' + margin.left + ',' + margin.top + ')'),
      width: Math.max(0, full.width - margin.left - margin.right),
      height: Math.max(0, full.height - margin.top - margin.bottom),
      margin,
    };
  };

  const makers = { left: 'axisLeft', right: 'axisRight', top: 'axisTop', bottom: 'axisBottom' };
  const axis = (plot, side, scale, options = {}) => {
    const isAcross = side === 'top' || side === 'bottom';
    const isCategory = !scale.ticks;
    const domain = scale.domain();
    const [length, depth] = isAcross ? [plot.width, plot.height] : [plot.height, plot.width];
    const { grid, maxLabelChars = Infinity, baseline = isAcross || isCategory } = options;
    const labels = options.format ??
      (!isCategory && typeof domain[0] === 'number' ? format.compact : undefined);
    const drawn = d3[makers[side]](scale)
      .tickSizeInner(grid ? -depth : 0)
      .tickSizeOuter(0)
      .tickPadding(8);
    const wanted = options.ticks ?? ticks(length, isAcross ? 80 : 44);
    if (Array.isArray(wanted)) drawn.tickValues(wanted);
    else if (isCategory && isAcross) {
      // As many names as fit side by side, evenly spaced.
      const names = domain.map((value, index) => String(labels ? labels(value, index) : value));
      const longest = Math.min(maxLabelChars, Math.max(0, ...names.map((name) => name.length)));
      const every = Math.max(1, Math.ceil(((longest * 6.5 + 8) * domain.length) / length));
      drawn.tickValues(domain.filter((_, index) => index % every === 0));
    } else if (!isCategory) drawn.ticks(wanted, labels);
    // A log scale picks which of its ticks to name; it was given the format above.
    if (labels && !scale.base) drawn.tickFormat(labels);
    // Under the marks, whichever was drawn first.
    const group = plot.g.insert('g', ':first-child')
      .attr('class', 'vis-axis')
      .attr('transform', 'translate(' + (side === 'right' ? plot.width : 0) + ',' +
        (side === 'bottom' ? plot.height : 0) + ')')
      .call(drawn);
    if (!baseline) group.select('.domain').remove();
    group.selectAll('.tick text').each(function () {
      const name = this.textContent;
      if (name.length <= maxLabelChars) return;
      this.textContent = name.slice(0, maxLabelChars - 1) + '…';
      this.dataset.tooltip = name;
    });
    return group;
  };

  const legend = (target, items) => {
    const element = elementOf(target);
    element.querySelector(':scope > .vis-legend')?.remove();
    const list = document.createElement('div');
    list.className = 'vis-legend';
    for (const item of items) {
      const entry = document.createElement('span');
      const swatch = document.createElement('i');
      entry.className = 'vis-legend-item';
      swatch.className = 'vis-swatch';
      swatch.style.setProperty('--swatch', item.color ?? color(item.slot));
      entry.append(swatch, item.label);
      list.append(entry);
    }
    element.append(list);
  };

  let tip;
  const tooltip = {
    show(event, text) {
      if (!tip) {
        tip = document.body.appendChild(document.createElement('div'));
        tip.className = 'vis-tooltip';
      }
      tip.hidden = false;
      // In plain markup a line break is written as a backslash and an n.
      tip.textContent = String(text).replaceAll('\\n', '\n');
      const { clientWidth, clientHeight } = document.documentElement;
      const above = event.clientY - tip.offsetHeight - 12;
      const below = Math.min(event.clientY + 16, clientHeight - tip.offsetHeight);
      const left = Math.min(event.clientX + 12, clientWidth - tip.offsetWidth);
      tip.style.left = Math.max(0, left) + 'px';
      tip.style.top = Math.max(0, above >= 0 ? above : below) + 'px';
    },
    hide() {
      if (tip) tip.hidden = true;
    },
  };
  let described = null;
  addEventListener('pointermove', (event) => {
    const mark = event.target.closest?.('[data-tooltip]') ?? null;
    if (mark) tooltip.show(event, mark.dataset.tooltip);
    // A tooltip that the visual's own code shows is its own to hide.
    else if (described) tooltip.hide();
    described = mark;
  });
  document.documentElement.addEventListener('pointerleave', tooltip.hide);

  const theme = () => window.droidex.theme.colorScheme;
  window.vis = {
    plot, axis, highlight, legend, color, token, ramp, ticks, width, format, tooltip, theme,
    resolveColor: (slot) => literal(color(slot)),
    onResize(draw) {
      let last = innerWidth;
      addEventListener('resize', () => {
        if (innerWidth === last) return;
        last = innerWidth;
        draw(last);
      });
    },
    onThemeChange(listener) {
      addEventListener('droidex:themechange', () => listener(theme()));
    },
  };
})();
`;

export function isDroidVisual(source: string): boolean {
  return source.includes('<droid-visualization>');
}

/** The skill asks for D3 with a marker, and never names a place to load it from. */
export function withD3(source: string): string {
  return source.replace(
    /<script\b[^>]*\bdata-runtime=["']?d3\b[^>]*>\s*<\/script>/i,
    `<script src="${D3_SOURCE}" crossorigin="anonymous"></script>`,
  );
}

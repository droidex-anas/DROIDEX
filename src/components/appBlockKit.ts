// What a block that starts with `<div class="ui">` is styled and charted with, so
// an agent can show a small visual in a few lines of plain HTML. The names here
// are the ones VISUALS_GUIDANCE in sidecar/src/sessionGuidance.ts teaches.

export const KIT_STYLES = `
.ui { display: grid; gap: 12px; font-size: 14px; line-height: 1.5; }
.ui :where(h1, h2, h3, h4, p, ul, ol, figure) { margin: 0; }
.ui :where(h1, h2, h3, h4, caption) { font-size: 15px; font-weight: 500; }
.ui :where(small, .muted) { color: var(--app-muted); font-size: 13px; }
.ui .row { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr)); }
.ui .card { display: grid; gap: 8px; align-content: start; min-width: 0; padding: 14px 16px; border-radius: 12px; background: var(--app-surface); }
.ui .stat { color: var(--app-muted); font-size: 13px; }
.ui .stat b { display: block; color: var(--app-foreground); font-size: 28px; font-weight: 500; line-height: 1.25; font-variant-numeric: tabular-nums; }
.ui .badge { justify-self: start; padding: 2px 8px; border-radius: 99px; background: color-mix(in srgb, var(--app-foreground) 9%, transparent); font-size: 12px; }
.ui :where(button, input, select, textarea) { padding: 6px 12px; font-size: 13px; }
.ui :where(input[type="range"], input[type="checkbox"], input[type="radio"]) { padding: 0; accent-color: var(--app-accent); }
.ui button { justify-self: start; cursor: pointer; transition: background-color 150ms ease-out; }
.ui button:hover { background: color-mix(in srgb, var(--app-foreground) 9%, var(--app-surface)); }
.ui :focus-visible { outline: 2px solid var(--app-accent); outline-offset: -2px; }
.ui table { width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }
.ui caption { padding-bottom: 8px; text-align: start; }
.ui :where(th, td) { padding: 7px 12px 7px 0; border-bottom: 1px solid var(--app-border); text-align: start; }
.ui th { color: var(--app-muted); font-weight: 400; }
.ui table[data-chart] { display: none; }
.chart { position: relative; min-width: 0; }
.chart .data { position: absolute; top: 0; width: 1px; height: 1px; overflow: hidden; }
.chart .data table { display: table; }
.chart .drawing { display: grid; gap: 10px; font-size: 13px; font-variant-numeric: tabular-nums; }
.chart .title { font-size: 15px; font-weight: 500; }
.chart [data-series] { --series: var(--app-accent); }
.chart [data-series="1"] { --series: color-mix(in srgb, var(--app-foreground) 45%, transparent); }
.chart [data-series="2"] { --series: color-mix(in srgb, var(--app-foreground) 25%, transparent); }
.chart .legend { display: flex; flex-wrap: wrap; gap: 4px 16px; color: var(--app-muted); }
.chart .legend [data-series]::before { content: ""; display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 2px; background: var(--series); }
.chart .bars { display: grid; grid-template-columns: fit-content(40%) 1fr; gap: 10px 12px; align-items: center; }
.chart .tracks { display: grid; gap: 3px; }
.chart .track { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
.chart .bar { height: 16px; min-width: 2px; border-radius: 4px; background: var(--series); }
.chart .plot { position: relative; height: 180px; margin: 8px 8px 22px 0; }
.chart .plot svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.chart path { fill: none; stroke: var(--series); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.chart .tick { position: absolute; inset-inline: 0; border-top: 1px solid var(--app-border); }
.chart .tick span { position: absolute; right: 100%; padding-right: 10px; transform: translateY(-50%); color: var(--app-muted); font-size: 12px; line-height: 1; white-space: nowrap; }
.chart .name { position: absolute; top: calc(100% + 6px); transform: translateX(-50%); color: var(--app-muted); font-size: 12px; line-height: 1.3; white-space: nowrap; }
.chart .name[data-side="end"] { transform: translateX(-100%); }
.chart .point { position: absolute; inset-block: 0; transform: translateX(-50%); }
.chart .point::before { content: ""; position: absolute; inset-block: 0; left: 50%; border-left: 1px solid var(--app-muted); }
.chart .point span { position: absolute; top: 0; left: 50%; z-index: 1; padding: 4px 8px; border-radius: 6px; background: var(--app-foreground); color: var(--app-background); font-size: 12px; white-space: pre; }
.chart .point[data-side="end"] span { right: 50%; left: auto; }
.chart .point:not(:hover)::before, .chart .point:not(:hover) span { visibility: hidden; }
@media (prefers-reduced-motion: no-preference) { .chart .bar { transition: width 240ms ease-out; } }
`;

// Draws each `<table data-chart>` below `root`, keeping the table for screen
// readers. It runs on every version of a block being written, where a table with
// no numbers yet stays hidden, and once on the finished one, where it is shown.
export const KIT_SCRIPT = String.raw`
  const drawCharts = (root, isFinished) => {
    const make = (parent, tag, className, text, style) => {
      const element = document.createElement(tag);
      if (className) element.className = className;
      if (text) element.textContent = text;
      for (const name in style) element.style.setProperty(name, style[name]);
      parent.append(element);
      return element;
    };
    const percent = (part) => (part * 100).toFixed(2) + '%';
    const amount = (text) => {
      const [, sign, digits, scale] =
        /([-−])?\s*[^\d\s.\-−]?\s*(\d[\d,]*\.?\d*|\.\d+)\s*([kMB](?![A-Za-z]))?/.exec(text) ?? [];
      if (!digits) return NaN;
      const size = Number(digits.replaceAll(',', '')) * ({ k: 1e3, M: 1e6, B: 1e9 }[scale] ?? 1);
      return sign ? -size : size;
    };
// A value's own sign and unit, such as "$" or "ms".
    const unitOf = (text) =>
      /^([^\d\s.\-−]?)[^A-Za-z%°×]*(?:[kMB](?![A-Za-z]))?\s*(.*)$/.exec(text)?.slice(1) ?? ['', ''];

    const drawBars = (drawing, points, low, high) => {
      const position = (value) => (value - low) / (high - low);
      const bars = make(drawing, 'div', 'bars');
      const room = Math.max(...points.flatMap((point) => point.texts.map((text) => text.length)));
      const space = '(100% - ' + room + 'ch - 8px)';
      for (const point of points) {
        make(bars, 'span', '', point.name);
        const tracks = make(bars, 'div', 'tracks');
        point.texts.forEach((text, series) => {
          const [from, to] = [0, amount(text) || 0].sort((a, b) => a - b).map(position);
          const track = make(tracks, 'div', 'track');
          make(track, 'span', 'bar', '', {
            width: 'calc(' + space + ' * ' + (to - from).toFixed(4) + ')',
            'margin-left': 'calc(' + space + ' * ' + from.toFixed(4) + ')',
          }).dataset.series = series;
          make(track, 'span', '', text);
        });
      }
    };

    const drawLines = (drawing, points, heads, low, high, step) => {
      const height = (value) => ((value - low) / (high - low)) * 100;
      const across = (index) => (points.length > 1 ? (index / (points.length - 1)) * 100 : 50);
      const [before, unit] = unitOf(points[0].texts[0]);
      const after = unit.length > 4 ? '' : unit.length > 1 ? ' ' + unit : unit;
      const ticks = [];
      for (let value = low; value <= high + step / 2; value += step) {
        const size = Math.abs(value).toLocaleString('en', {
          maximumSignificantDigits: 6,
          notation: high >= 1e4 ? 'compact' : 'standard',
        });
        ticks.push({ value, text: (value < 0 ? '−' : '') + before + size + after });
      }
      const plot = make(drawing, 'div', 'plot', '', {
        'margin-left': Math.max(...ticks.map((tick) => tick.text.length)) + 1.5 + 'ch',
      });
      for (const tick of ticks)
        make(make(plot, 'div', 'tick', '', { bottom: height(tick.value) + '%' }), 'span', '', tick.text);

      const paths = points[0].texts.map((_, series) => {
        const steps = points.map((point, index) => {
          const value = amount(point.texts[series] ?? '');
          return Number.isNaN(value) ? '' : across(index).toFixed(2) + ' ' + (100 - height(value)).toFixed(2);
        });
        // A missing value leaves a gap in the line.
        const drawn = steps.map((step, index) => step && (steps[index - 1] ? 'L' : 'M') + step);
        return '<path data-series="' + series + '" d="' + drawn.join('') + '"/>';
      });
      plot.insertAdjacentHTML(
        'beforeend',
        '<svg viewBox="0 0 100 100" preserveAspectRatio="none">' + paths.join('') + '</svg>',
      );
      const every = Math.ceil(points.length / 7);
      points.forEach((point, index) => {
        const left = across(index) + '%';
        if (index % every === 0)
          make(plot, 'span', 'name', point.name, { left }).dataset.side = left === '100%' ? 'end' : '';
        const mark = make(plot, 'div', 'point', '', { left, width: 100 / points.length + '%' });
        mark.dataset.side = across(index) > 50 ? 'end' : '';
        const values = point.texts.map((text, series) => (heads[series] + ' ' + text).trim());
        make(mark, 'span', '', [point.name, ...values].join('\n'));
      });
    };

    const drawChart = (drawing, points, heads, isLine) => {
      const known = points.flatMap((point) => point.texts.map(amount)).filter((value) => !Number.isNaN(value));
      if (known.length === 0) return;
      const [least, most] = [Math.min(...known), Math.max(...known)];
      // A line may start above zero when its values sit close together. A bar never may.
      const floor = isLine && least > most / 2 ? least : Math.min(0, least);
      const rough = (Math.max(0, most) - floor || Math.abs(most) || 1) / 4;
      const power = 10 ** Math.floor(Math.log10(rough));
      const step = power * [1, 2, 5, 10].find((size) => size * power >= rough);
      if (isLine) {
        const low = Math.floor(floor / step) * step;
        drawLines(drawing, points, heads, low, Math.max(Math.ceil(most / step) * step, low + step), step);
      } else {
        drawBars(drawing, points, floor, Math.max(0, most) || floor + 1);
      }
    };

    for (const table of root.querySelectorAll('.ui table[data-chart]')) {
      const rows = [...table.rows].map((row) => [...row.cells]).filter((row) => row.length > 1);
      const isHeading = (row) => row.every((cell) => cell.tagName === 'TH');
      const textOf = (row) => row.map((cell) => cell.textContent.trim());
      const head = textOf(rows.find(isHeading) ?? []);
      const body = rows.filter((row) => !isHeading(row)).map(textOf);
      let heads = head.slice(1);
      let points = body.map(([name, ...texts]) => ({ name, texts }));
      // One long row holds a point in every column.
      if (body.length === 1 && head.length > 2) {
        const isNamed = Number.isNaN(amount(body[0][0]));
        heads = [isNamed ? body[0][0] : ''];
        points = head
          .map((name, index) => ({ name, texts: [body[0][index] ?? ''] }))
          .slice(isNamed ? 1 : 0);
      }
      if (!points.some((point) => point.texts.some((text) => !Number.isNaN(amount(text))))) {
        if (isFinished) delete table.dataset.chart;
        continue;
      }
      const series = points[0].texts.map((_, index) => index);
      heads = series.map((index) => heads[index] ?? '');

      const figure = document.createElement('figure');
      figure.className = 'chart';
      table.replaceWith(figure);
      make(figure, 'div', 'data').append(table);
      const drawing = make(figure, 'div', 'drawing');
      drawing.setAttribute('aria-hidden', 'true');
      if (table.caption) make(drawing, 'span', 'title', table.caption.textContent);

      const isLine = table.dataset.chart === 'line';
      const units = new Set(points[0].texts.map((text) => unitOf(text).join()));
      if (units.size > 1) {
        // Milliseconds and megabytes cannot share a scale, so each gets its own.
        for (const index of series) {
          make(drawing, 'span', 'legend', heads[index]);
          const own = points.map(({ name, texts }) => ({ name, texts: [texts[index] ?? ''] }));
          drawChart(drawing, own, [''], isLine);
        }
        continue;
      }
      if (series.length > 1) {
        const legend = make(drawing, 'div', 'legend');
        for (const index of series) make(legend, 'span', '', heads[index]).dataset.series = index;
      }
      drawChart(drawing, points, heads, isLine);
    }
  };
`;

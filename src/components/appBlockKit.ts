// What a block in `<div class="ui">` is styled and charted with, so an agent can
// show a small visual in a few lines of plain HTML. The names here are the ones
// VISUALS_GUIDANCE in sidecar/src/sessionGuidance.ts teaches.

export const KIT_STYLES = `
.ui { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; font-size: 15px; line-height: 1.5; }
.ui > :is(table, .droidex-chart) + *, .ui > :is(.row, .card) + :not(.row, .card) { margin-top: 12px; }
.ui :where(h1, h2, h3, h4, p, ul, ol, figure) { margin: 0; }
.ui :where(ul, ol) { padding-left: 20px; }
.ui :where(h1, h2, h3, h4, caption) { font-size: 15px; font-weight: 500; }
.ui :where(b, strong) { font-weight: 500; }
.ui :where(small, .muted, label) { color: var(--app-muted); font-size: 13px; }
.ui .row { --least: 150px; display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(min(var(--least), 100%), 1fr)); }
.ui .row:has(.stat) { --least: 112px; }
.ui .card { display: flex; flex-direction: column; gap: 8px; min-width: 0; padding: 16px; border-radius: 12px; background: var(--app-surface); }
.ui .card[style*="center"] { align-items: center; }
.ui .card > br { display: none; }
.ui .stat { color: var(--app-muted); font-size: 13px; }
.ui .stat b { display: block; color: var(--app-foreground); font-size: 28px; line-height: 1.25; font-variant-numeric: tabular-nums; }
.ui .stat b + br { display: none; }
.ui .card.stat { gap: 4px; }
.ui .badge { align-self: start; justify-self: start; padding: 2px 8px; border-radius: 99px; background: color-mix(in srgb, var(--app-foreground) 9%, transparent); font-size: 12px; }
.ui :where(label) { display: grid; gap: 8px; }
.ui :where(label:has(> [type="checkbox"], > [type="radio"])) { display: flex; align-items: center; }
.ui :where(button, input, select, textarea) { border-color: transparent; padding: 6px 12px; background: color-mix(in srgb, var(--app-foreground) 7%, transparent); font-size: 13px; line-height: 18px; }
.ui :where(input[type="range"], input[type="checkbox"], input[type="radio"]) { padding: 0; accent-color: var(--app-accent); }
.ui :where(input[type="range"]) { background: none; }
.ui :where(button) { align-self: start; justify-self: start; min-width: 64px; font-weight: 500; transition: background-color 150ms ease-out; }
/* Cards side by side keep their buttons on one line. */
.ui .card > :is(button, :has(> button)):last-child { margin-top: auto; }
.ui .card[style*="center"] > * { align-self: auto; }
.ui :where(button:enabled) { cursor: pointer; }
.ui :where(button:enabled:hover) { background: color-mix(in srgb, var(--app-foreground) 12%, transparent); }
.ui :where(button:enabled:active) { background: color-mix(in srgb, var(--app-foreground) 17%, transparent); }
.ui :where(button:disabled) { opacity: 0.5; }
.ui :focus-visible { outline: 2px solid var(--app-accent); outline-offset: -2px; }
.ui table { width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }
.ui caption { padding-bottom: 8px; text-align: start; }
.ui :where(th, td) { padding: 8px 12px 8px 0; text-align: start; vertical-align: top; }
.ui :where(tr + tr > *, thead + tbody > tr > *) { border-top: 1px solid var(--app-border); }
.ui th { color: var(--app-muted); font-weight: 400; }
.ui table[data-chart]:not([data-plain]) { display: none; }
/* A row that has to wrap wraps evenly instead of leaving one behind. */
@media (max-width: 800px) {
  .ui .row:has(> :nth-child(5)):not(:has(> :nth-child(7))) { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 640px) {
  .ui .row:has(> :nth-child(4):last-child):not(:has(.stat)) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 485px) {
  .ui .row:has(> :nth-child(3):last-child):not(:has(.stat)) { grid-template-columns: minmax(0, 1fr); }
  .ui .row:has(> :nth-child(4)):not(:has(> :nth-child(7))) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 359px) {
  .ui .row:has(> :nth-child(3):last-child) { grid-template-columns: minmax(0, 1fr); }
}
.droidex-chart { container-type: inline-size; position: relative; width: 100%; min-width: 0; }
.droidex-chart .data { position: absolute; top: 0; width: 1px; height: 1px; overflow: hidden; }
.droidex-chart .data table { display: table; }
.droidex-chart .drawing { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; font-size: 13px; line-height: 18px; font-variant-numeric: tabular-nums; }
.droidex-chart .title { color: var(--app-foreground); font-size: 15px; font-weight: 500; }
.droidex-chart .heading { color: var(--app-muted); }
.droidex-chart :is(.bars, .plot) + .heading { margin-top: 4px; }
.droidex-chart [data-series] { --series: var(--app-accent); }
.droidex-chart [data-series="1"] { --series: color-mix(in srgb, var(--app-foreground) 70%, transparent); }
.droidex-chart [data-series="2"] { --series: color-mix(in srgb, var(--app-foreground) 50%, transparent); }
.droidex-chart .legend { display: flex; flex-wrap: wrap; gap: 4px 16px; color: var(--app-muted); }
.droidex-chart .legend [data-series]::before { content: ""; display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 2px; background: var(--series); }
.droidex-chart .bars { display: grid; grid-template-columns: fit-content(40%) minmax(0, 1fr); gap: 10px 12px; align-items: center; }
.droidex-chart .tracks { display: grid; gap: 4px; }
.droidex-chart .track { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
.droidex-chart .bar { flex: none; height: 16px; min-width: 2px; border-radius: 4px; background: var(--series); }
.droidex-chart .plot { position: relative; height: 180px; margin: 8px 4px 24px 0; }
.droidex-chart svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.droidex-chart path { fill: none; stroke: var(--series); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.droidex-chart .tick { position: absolute; inset-inline: 0; border-top: 1px solid var(--app-border); }
.droidex-chart .tick span { position: absolute; right: 100%; padding-right: 10px; transform: translateY(-50%); color: var(--app-muted); font-size: 12px; line-height: 1; white-space: nowrap; }
.droidex-chart .name { position: absolute; top: calc(100% + 8px); max-width: 16ch; overflow: hidden; transform: translateX(-50%); color: var(--app-muted); font-size: 12px; line-height: 16px; text-overflow: ellipsis; white-space: nowrap; }
.droidex-chart .name[data-side="start"] { transform: none; }
.droidex-chart .name[data-side="end"] { transform: translateX(-100%); }
/* The last point reaches past the plot, which must not make the chart wider. */
.droidex-chart .points { position: absolute; inset: 0; overflow: clip; overflow-clip-margin: 4px; }
.droidex-chart .point { position: absolute; inset-block: 0; transform: translateX(-50%); }
.droidex-chart .point::before { content: ""; position: absolute; inset-block: 0; left: 50%; border-left: 1px solid var(--app-border); }
.droidex-chart .point i { position: absolute; left: 50%; width: 8px; height: 8px; border-radius: 99px; background: linear-gradient(var(--series), var(--series)), var(--app-background); transform: translate(-50%, 50%); }
.droidex-chart .point span { position: absolute; top: 0; left: calc(50% + 10px); z-index: 1; padding: 6px 10px; border-radius: 8px; background: var(--app-foreground); color: var(--app-background); font-size: 12px; line-height: 16px; white-space: pre; }
.droidex-chart .point[data-side="end"] span { right: calc(50% + 10px); left: auto; }
.droidex-chart .point:not(:hover) > *, .droidex-chart .point:not(:hover)::before { visibility: hidden; }
@container (max-width: 440px) {
  .droidex-chart .bars { grid-template-columns: minmax(0, 1fr); gap: 4px; }
  .droidex-chart .tracks:not(:last-child) { margin-bottom: 8px; }
  .droidex-chart .name:nth-child(even) { display: none; }
}
`;

// Draws each `<table data-chart>` of a page, keeping the table for screen
// readers. A table still being written ends in an empty row. One whose numbers
// cannot share a scale is shown as the table it is.
export const KIT_SCRIPT = String.raw`
  const applyKit = (page) => {
    const scales = [
      { ns: 1e-9, 'µs': 1e-6, ms: 1e-3, s: 1, min: 60, h: 3600 },
      { kB: 1, KB: 1, MB: 1e3, GB: 1e6, TB: 1e9 },
    ];
    const maxSharedSeries = 3;
    const make = (parent, tag, className, text, style) => {
      const element = document.createElement(tag);
      if (className) element.className = className;
      if (text) element.textContent = text;
      for (const name in style) element.style.setProperty(name, style[name]);
      parent.append(element);
      return element;
    };
    // "1.234,56" and "12,5" would be read as other numbers than they are.
    const hasDecimalComma = /\.\d+,\d|\d,\d{1,2}(?!\d)/;
    const read = (text) => {
      if (hasDecimalComma.test(text)) return undefined;
      const number =
        /([-−]?)\s*\p{Sc}?\s*(\d{1,3}(?:[,\u00a0\u202f ]\d{3})+(?:\.\d+)?|\d*\.?\d+)\s*([kKMBT](?!\p{L}))?([^(,;]*)/u.exec(text);
      if (!number) return undefined;
      const [, sign, digits, scale, rest] = number;
      const size = Number(digits.replace(/[^\d.]/g, '')) *
        ({ k: 1e3, K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[scale] ?? 1);
      const currency = /\p{Sc}/u.exec(text)?.[0] ?? '';
      return { value: sign ? -size : size, currency, unit: rest.replace(currency, '').trim() };
    };
    // How to read these cells on one scale, if they have one.
    const measure = (texts) => {
      const cells = texts.map(read).filter(Boolean);
      const withUnit = cells.filter((cell) => cell.value || cell.unit || cell.currency);
      const { currency, unit } = withUnit[0] ?? { currency: '', unit: '' };
      const kinds = new Set(
        withUnit.map((cell) => cell.currency + cell.unit.replace(/(?<=\p{L}{3})s$/u, '')),
      );
      const scale = kinds.size > 1 && scales.find((sizes) => withUnit.every((cell) => cell.unit in sizes));
      if (cells.length === 0 || (kinds.size > 1 && !scale)) return undefined;
      const valueOf = (text) => {
        const cell = read(text);
        if (!cell) return NaN;
        return scale && cell.value ? (cell.value * scale[cell.unit]) / scale[unit] : cell.value;
      };
      return { valueOf, currency, unit };
    };

    const drawBars = (drawing, points, { valueOf }, least, most) => {
      const low = Math.min(0, least);
      const high = Math.max(0, most, low + (least === 0 && most === 0 ? 1 : 0));
      const position = (value) => (value - low) / (high - low);
      const bars = make(drawing, 'div', 'bars');
      const room = 1 + Math.max(...points.flatMap((point) => point.texts.map((text) => text.length)));
      const space = '(100% - ' + room + 'ch - 8px)';
      for (const point of points) {
        make(bars, 'span', '', point.name);
        const tracks = make(bars, 'div', 'tracks');
        point.texts.forEach((text, series) => {
          const value = valueOf(text);
          const track = make(tracks, 'div', 'track');
          const [from, to] = [0, value || 0].sort((a, b) => a - b).map(position);
          make(track, 'span', 'bar', '', {
            width: 'calc(' + space + ' * ' + (to - from).toFixed(4) + ')',
            'margin-left': 'calc(' + space + ' * ' + from.toFixed(4) + ')',
            visibility: Number.isNaN(value) ? 'hidden' : 'visible',
          }).dataset.series = series;
          make(track, 'span', '', text || '–');
        });
      }
    };

    const drawLines = (drawing, points, heads, { valueOf, currency, unit }, least, most) => {
      // A line may start above zero when its values sit close together. A bar never may.
      const floor = least > most / 2 && least < most ? least : Math.min(0, least);
      const rough = (Math.max(0, most) - floor || 1) / 4;
      const power = 10 ** Math.floor(Math.log10(rough));
      const step = power * ([1, 2, 5].find((size) => size * power >= rough) ?? 10);
      const low = Math.floor(floor / step) * step;
      const high = Math.max(Math.ceil(Math.max(0, most) / step) * step, low + step);
      const height = (value) => ((value - low) / (high - low)) * 100;
      const across = (index) => (points.length > 1 ? (index / (points.length - 1)) * 100 : 0);

      const after = unit.length > 4 ? '' : unit.length > 1 ? ' ' + unit : unit;
      const labels = [];
      for (let value = low; value <= high + step / 2; value += step) {
        const size = Math.abs(value).toLocaleString('en', {
          maximumSignificantDigits: 6,
          notation: Math.max(-low, high) >= 1e4 ? 'compact' : 'standard',
        });
        labels.push((value < -step / 2 ? '−' : '') + currency + size + after);
      }
      const plot = make(drawing, 'div', 'plot', '', {
        'margin-left': Math.max(...labels.map((label) => label.length)) + 1.5 + 'ch',
      });
      const ticks = make(plot, 'div');
      labels.forEach((label, index) => {
        const bottom = (index / (labels.length - 1)) * 100 + '%';
        make(make(ticks, 'div', 'tick', '', { bottom }), 'span', '', label);
      });

      const paths = heads.map((_, series) => {
        let isGap = true;
        const steps = points.flatMap((point, index) => {
          const value = valueOf(point.texts[series]);
          const start = isGap ? 'M' : 'L';
          isGap = Number.isNaN(value);
          if (isGap) return [];
          const place = across(index).toFixed(2) + ' ' + (100 - height(value)).toFixed(2);
          return start === 'M' ? ['M' + place, 'L' + place] : ['L' + place];
        });
        // Resting on its last point, a path keeps its length while rows arrive,
        // so it can grow out of its end instead of being swapped.
        const last = steps.at(-1)?.replace('M', 'L') ?? '';
        const rest = last.repeat(Math.max(0, 32 - steps.length));
        return '<path data-series="' + series + '" d="' + steps.join('') + rest + '"/>';
      });
      plot.insertAdjacentHTML(
        'beforeend',
        '<svg viewBox="0 0 100 100" preserveAspectRatio="none">' + paths.join('') + '</svg>',
      );

      const longest = Math.min(16, Math.max(...points.map((point) => point.name.length)));
      const every = Math.ceil(points.length / Math.min(7, Math.floor(84 / (longest * 1.25 + 4))));
      const names = make(plot, 'div');
      const marks = make(plot, 'div', 'points');
      points.forEach((point, index) => {
        const left = across(index) + '%';
        if (index % every === 0)
          make(names, 'span', 'name', point.name, { left }).dataset.side =
            index === 0 ? 'start' : index === points.length - 1 ? 'end' : '';
        const mark = make(marks, 'div', 'point', '', { left, width: 100 / points.length + '%' });
        mark.dataset.side = across(index) > 50 ? 'end' : '';
        point.texts.forEach((text, series) => {
          const value = valueOf(text);
          if (!Number.isNaN(value))
            make(mark, 'i', '', '', { bottom: height(value) + '%' }).dataset.series = series;
        });
        const values = point.texts.map((text, series) => (heads[series] + ' ' + (text || '–')).trim());
        make(mark, 'span', '', [point.name, ...values].join('\n'));
      });
    };

    const drawChart = (drawing, points, heads, isLine) => {
      const texts = points.flatMap((point) => point.texts);
      const measured = measure(texts);
      const known = texts.map(measured.valueOf).filter((value) => !Number.isNaN(value));
      const [least, most] = [Math.min(...known), Math.max(...known)];
      if (isLine) drawLines(drawing, points, heads, measured, least, most);
      else drawBars(drawing, points, measured, least, most);
    };

    // Agents leave the wrapper out now and then, so the body stands in for it.
    const names = '.row, .card, .stat, [data-chart], [data-prompt]';
    if (!page.querySelector('.ui, [data-droidex-app-root], droid-visualization') && page.querySelectorAll(names).length > 0)
      page.body.classList.add('ui');

    for (const table of page.querySelectorAll('.ui table[data-chart]')) {
      const drawn = table.closest('.droidex-chart');
      const rows = [...table.rows].map((row) => [...row.cells]);
      const isOpen = !rows.at(-1)?.length;
      const isHeading = (row) => row.every((cell) => cell.tagName === 'TH');
      const textOf = (row) => row.map((cell) => cell.textContent.trim());
      const filled = rows.filter((row) => row.length > 1);
      const head = textOf(filled.find(isHeading) ?? []);
      const body = filled.filter((row) => !isHeading(row)).map(textOf);
      let heads = head.slice(1);
      let points = body.map(([name, ...texts]) => ({ name, texts }));
      // One long row holds a point in every column.
      if (!isOpen && body.length === 1 && head.length > 2) {
        const [row] = body;
        const isNamed = /^\p{L}/u.test(row[0]) || row.length < head.length;
        const texts = isNamed ? row.slice(1) : row;
        heads = [isNamed ? row[0] : ''];
        points = head.slice(-texts.length).map((name, index) => ({ name, texts: [texts[index]] }));
      }
      const count = Math.max(0, ...points.map((point) => point.texts.length));
      const series = Array.from({ length: count }, (_, index) => index);
      heads = series.map((index) => heads[index] ?? '');
      for (const point of points) point.texts = series.map((index) => point.texts[index] ?? '');

      const column = (index) => points.map(({ name, texts }) => ({ name, texts: [texts[index]] }));
      const hasScales = series.every((index) => measure(points.map((point) => point.texts[index])));
      if (count === 0 || !hasScales) {
        if (!isOpen) {
          // Its rows or numbers may still come, and then it is drawn after all.
          table.dataset.plain = '';
          drawn?.replaceWith(table);
        }
        continue;
      }

      delete table.dataset.plain;
      const figure = drawn ?? document.createElement('figure');
      if (drawn) drawn.lastElementChild.remove();
      else {
        figure.className = 'droidex-chart';
        table.replaceWith(figure);
        make(figure, 'div', 'data').append(table);
      }
      const drawing = make(figure, 'div', 'drawing');
      drawing.setAttribute('aria-hidden', 'true');
      if (table.caption) make(drawing, 'span', 'title', table.caption.textContent.trim());

      const isLine = table.dataset.chart === 'line' && (isOpen || points.length > 1);
      const isShared = count <= maxSharedSeries && measure(points.flatMap((point) => point.texts));
      if (isShared) {
        if (count > 1) {
          const legend = make(drawing, 'div', 'legend');
          for (const index of series) make(legend, 'span', '', heads[index]).dataset.series = index;
        }
        drawChart(drawing, points, heads, isLine);
        continue;
      }
      // Milliseconds and megabytes cannot share a scale, nor many series one
      // set of tones, so each gets a chart of its own.
      for (const index of series) {
        if (heads[index]) make(drawing, 'span', 'heading', heads[index]);
        drawChart(drawing, column(index), [''], isLine);
      }
    }
  };
`;

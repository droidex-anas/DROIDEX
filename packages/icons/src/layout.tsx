import { createIcon } from './Icon.js';
import { Dot } from './Dot.js';

const FRAME = (
  <path d="M8 4h8c3.6 0 5 1.4 5 5v6c0 3.6-1.4 5-5 5H8c-3.6 0-5-1.4-5-5V9c0-3.6 1.4-5 5-5Z" />
);

export const PanelLeft = createIcon(
  'panel-left',
  <>
    {FRAME}
    <path d="M8.5 4v16" />
  </>,
);

export const PanelRight = createIcon(
  'panel-right',
  <>
    {FRAME}
    <path d="M15.5 4v16" />
  </>,
);

export const PanelBottom = createIcon(
  'panel-bottom',
  <>
    {FRAME}
    <path d="M8.5 15.5h7" />
  </>,
);

export const Columns = createIcon(
  'columns',
  <>
    {FRAME}
    <path d="M12 4v16" />
  </>,
);

export const Maximize = createIcon(
  'maximize',
  <>
    <path d="M14 4h6v6" />
    <path d="m20 4-6 6" />
    <path d="M10 20H4v-6" />
    <path d="m4 20 6-6" />
  </>,
);

export const Minimize = createIcon(
  'minimize',
  <>
    <path d="m20 4-6 6" />
    <path d="M14 4.5V10h5.5" />
    <path d="m4 20 6-6" />
    <path d="M10 19.5V14H4.5" />
  </>,
);

export const LayoutTemplate = createIcon(
  'layout-template',
  <>
    <rect x="3" y="4" width="18" height="6" rx="2.5" />
    <rect x="3" y="14" width="8" height="6" rx="2.5" />
    <rect x="15" y="14" width="6" height="6" rx="2.5" />
  </>,
);

export const Monitor = createIcon(
  'monitor',
  <>
    <rect x="3" y="4" width="18" height="12.5" rx="3" />
    <path d="M12 16.5V20" />
    <path d="M8 20h8" />
  </>,
);

export const Terminal = createIcon(
  'terminal',
  <>
    <path d="m5 7 5 5-5 5" />
    <path d="M12.5 17H19" />
  </>,
);

export const SquareTerminal = createIcon(
  'square-terminal',
  <>
    {FRAME}
    <path d="m8 9.5 3 3-3 3" />
    <path d="M12.5 15.5h3.5" />
  </>,
);

export const Server = createIcon(
  'server',
  <>
    <rect x="3" y="4" width="18" height="6.5" rx="2.5" />
    <rect x="3" y="13.5" width="18" height="6.5" rx="2.5" />
    <Dot cx={7} cy={7.25} />
    <Dot cx={7} cy={16.75} />
  </>,
);

export const Blocks = createIcon(
  'blocks',
  <>
    <rect x="14" y="3" width="7" height="7" rx="2.5" />
    <path d="M3 8.5A2.5 2.5 0 0 1 5.5 6H10v4.5h4.5v8a2.5 2.5 0 0 1-2.5 2.5H5.5A2.5 2.5 0 0 1 3 18.5Z" />
  </>,
);

export const Boxes = createIcon(
  'boxes',
  <>
    <path d="m8 5.5 4-2 4 2v4l-4 2-4-2Z" />
    <path d="m8 5.5 4 2 4-2" />
    <path d="M12 7.5v4" />
    <path d="m3.5 14.5 4-2 4 2v4l-4 2-4-2Z" />
    <path d="m3.5 14.5 4 2 4-2" />
    <path d="M7.5 16.5v4" />
    <path d="m12.5 14.5 4-2 4 2v4l-4 2-4-2Z" />
    <path d="m12.5 14.5 4 2 4-2" />
    <path d="M16.5 16.5v4" />
  </>,
);
/* ── the inspector's glyphs: flex alignment and justification, text alignment,
   border styles, and wrap, drawn for a row direction ── */

/** A small filled bar, as these glyphs draw the items a flex row holds. */
function bar(x: number, y: number, width: number, height: number) {
  return (
    <rect
      key={`${String(x)}-${String(y)}`}
      x={x}
      y={y}
      width={width}
      height={height}
      rx="1.2"
      fill="currentColor"
      stroke="none"
    />
  );
}

/** The line an alignment glyph sits its bars against. */
function guide(d: string) {
  return <path d={d} />;
}

export const AlignItemsStart = createIcon(
  'align-items-start',
  <>
    {guide('M3 4.5h18')}
    {bar(6.5, 6.5, 4.5, 8)}
    {bar(13, 6.5, 4.5, 5.5)}
  </>,
);

export const AlignItemsCenter = createIcon(
  'align-items-center',
  <>
    {guide('M3 12h18')}
    {bar(6.5, 8, 4.5, 8)}
    {bar(13, 9.5, 4.5, 5)}
  </>,
);

export const AlignItemsEnd = createIcon(
  'align-items-end',
  <>
    {guide('M3 19.5h18')}
    {bar(6.5, 10, 4.5, 8)}
    {bar(13, 12.5, 4.5, 5.5)}
  </>,
);

export const AlignItemsBaseline = createIcon(
  'align-items-baseline',
  <>
    {guide('M3 16.5h18')}
    {bar(6.5, 7.5, 4.5, 9)}
    {bar(13, 10.5, 4.5, 6)}
  </>,
);

export const AlignItemsStretch = createIcon(
  'align-items-stretch',
  <>
    {bar(6.5, 5, 4.5, 14)}
    {bar(13, 5, 4.5, 14)}
  </>,
);

/* Justify glyphs mark the container's edges, or its centre line, so where the
   items sit along the row reads at a glance, and the three distributions stay
   apart: two items at the edges, two inset, three evenly. */
export const JustifyStart = createIcon(
  'justify-start',
  <>
    {guide('M4 5v14')}
    {bar(6.5, 7.5, 3.5, 9)}
    {bar(11.5, 7.5, 3.5, 9)}
  </>,
);

export const JustifyCenter = createIcon(
  'justify-center',
  <>
    {guide('M12 4v16')}
    {bar(6.5, 7.5, 3.5, 9)}
    {bar(14, 7.5, 3.5, 9)}
  </>,
);

export const JustifyEnd = createIcon(
  'justify-end',
  <>
    {guide('M20 5v14')}
    {bar(9, 7.5, 3.5, 9)}
    {bar(14, 7.5, 3.5, 9)}
  </>,
);

export const JustifyBetween = createIcon(
  'justify-between',
  <>
    {guide('M4 5v14')}
    {guide('M20 5v14')}
    {bar(6, 7.5, 3.5, 9)}
    {bar(14.5, 7.5, 3.5, 9)}
  </>,
);

export const JustifyAround = createIcon(
  'justify-around',
  <>
    {guide('M4 5v14')}
    {guide('M20 5v14')}
    {bar(7.5, 7.5, 3, 9)}
    {bar(13.5, 7.5, 3, 9)}
  </>,
);

export const JustifyEvenly = createIcon(
  'justify-evenly',
  <>
    {guide('M4 5v14')}
    {guide('M20 5v14')}
    {bar(6.5, 7.5, 2.5, 9)}
    {bar(10.75, 7.5, 2.5, 9)}
    {bar(15, 7.5, 2.5, 9)}
  </>,
);

export const AlignCenter = createIcon(
  'align-center',
  <>
    <path d="M6 6h12" />
    <path d="M8.5 12h7" />
    <path d="M7 18h10" />
  </>,
);

export const AlignRight = createIcon(
  'align-right',
  <>
    <path d="M8 6h12" />
    <path d="M13 12h7" />
    <path d="M11 18h9" />
  </>,
);

export const AlignJustify = createIcon(
  'align-justify',
  <>
    <path d="M4 6h16" />
    <path d="M4 12h16" />
    <path d="M4 18h16" />
  </>,
);

export const BorderSolid = createIcon('border-solid', <path d="M4 12h16" strokeWidth="2.5" />);

export const BorderDashed = createIcon(
  'border-dashed',
  <path d="M4 12h16" strokeWidth="2.5" strokeDasharray="4.5 3.5" />,
);

export const BorderDotted = createIcon(
  'border-dotted',
  <path d="M4 12h16" strokeWidth="2.5" strokeDasharray="0.5 3.5" />,
);

export const BorderDouble = createIcon(
  'border-double',
  <>
    <path d="M4 9h16" />
    <path d="M4 15h16" />
  </>,
);

export const NoWrap = createIcon(
  'no-wrap',
  <>
    <path d="M4 12h10.5" />
    <path d="m10.5 8 4 4-4 4" />
    <path d="M19 7v10" />
  </>,
);

export const Type = createIcon(
  'type',
  <>
    <path d="M5 7V5h14v2" />
    <path d="M12 5v14" />
    <path d="M9.5 19h5" />
  </>,
);

export const Picture = createIcon(
  'picture',
  <>
    <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
    <circle cx="9" cy="9.5" r="1.5" />
    <path d="m3.5 17 4.5-4.5a1 1 0 0 1 1.4 0l2.1 2.1" />
    <path d="m11.5 14.6 2.6-2.6a1 1 0 0 1 1.4 0l5 5" />
  </>,
);

export const Vector = createIcon(
  'vector',
  <>
    <path d="M7.5 18.5c6.5 0 11-4.5 11-11" />
    <rect x="3.5" y="16.5" width="4" height="4" rx="1" />
    <rect x="16.5" y="3.5" width="4" height="4" rx="1" />
  </>,
);

export const Component = createIcon(
  'component',
  <>
    <path d="M12 3.5 14.5 6 12 8.5 9.5 6Z" />
    <path d="M12 15.5 14.5 18 12 20.5 9.5 18Z" />
    <path d="M6 9.5 8.5 12 6 14.5 3.5 12Z" />
    <path d="M18 9.5 20.5 12 18 14.5 15.5 12Z" />
  </>,
);

export const Repeat = createIcon(
  'repeat',
  <>
    <path d="m17 3.5 2.5 2.5L17 8.5" />
    <path d="M4.5 11.5V10a4 4 0 0 1 4-4h11" />
    <path d="M7 20.5 4.5 18 7 15.5" />
    <path d="M19.5 12.5V14a4 4 0 0 1-4 4h-11" />
  </>,
);

// An artboard on the canvas: two rails each way that overrun their corners.
export const Frame = createIcon('frame', <path d="M7 3.5v17m10-17v17M3.5 7h17m-17 10h17" />);

export const Layers = createIcon(
  'layers',
  <>
    <path d="M11.1 4.2 4.6 7.45c-.8.4-.8 1.2 0 1.6l6.5 3.25c.6.3 1.2.3 1.8 0l6.5-3.25c.8-.4.8-1.2 0-1.6L12.9 4.2c-.6-.3-1.2-.3-1.8 0Z" />
    <path d="m4.5 12.5 6.6 3.3c.6.3 1.2.3 1.8 0l6.6-3.3" />
    <path d="m4.5 16.5 6.6 3.3c.6.3 1.2.3 1.8 0l6.6-3.3" />
  </>,
);

export const Box = createIcon(
  'box',
  <>
    <path d="m12.9 3.75 5.7 3.1c.6.35.9.85.9 1.55v7.2c0 .7-.3 1.2-.9 1.55l-5.7 3.1c-.6.3-1.2.3-1.8 0l-5.7-3.1c-.6-.35-.9-.85-.9-1.55V8.4c0-.7.3-1.2.9-1.55l5.7-3.1c.6-.3 1.2-.3 1.8 0Z" />
    <path d="M4.9 7.6 12 11.5l7.1-3.9M12 11.5v8.75" />
  </>,
);

export const Palette = createIcon(
  'palette',
  <>
    <path d="M12 3.5a8.5 8.5 0 0 0 0 17c1.1 0 1.75-.75 1.75-1.6 0-.5-.2-.9-.45-1.25-.3-.4-.5-.8-.5-1.3 0-.95.75-1.6 1.7-1.6h1.75a4.25 4.25 0 0 0 4.25-4.25c0-3.9-3.8-7-8.5-7Z" />
    <path d="M7.75 12h.01M9.75 8h.01m4.49-.5h.01" />
  </>,
);

export const PaletteFilled = createIcon(
  'palette-filled',
  <path
    fill="currentColor"
    stroke="none"
    fillRule="evenodd"
    d="M12 2.5c-5.4 0-9.5 4.1-9.5 9.5s4.2 9.5 9.5 9.5c1.9 0 3-1.2 3-2.6 0-1.2-1.2-1.8-1.2-2.7 0-.6.5-1 1.2-1h1.6c3 0 5-2 5-4.8 0-4.5-4.4-7.9-9.6-7.9ZM5.2 12a1.6 1.6 0 1 0 3.2 0 1.6 1.6 0 1 0-3.2 0ZM8 7.6a1.6 1.6 0 1 0 3.2 0 1.6 1.6 0 1 0-3.2 0Zm5.3-.2a1.6 1.6 0 1 0 3.2 0 1.6 1.6 0 1 0-3.2 0Z"
  />,
);

export const MoveHorizontal = createIcon(
  'move-horizontal',
  <path d="M3.5 12h17M7 8.5 3.5 12 7 15.5m10-7 3.5 3.5-3.5 3.5" />,
);

// Motion: three streams, two of them curling off at the end.
export const Wind = createIcon(
  'wind',
  <path d="M3.5 9h9.75a2.75 2.75 0 1 0-2.6-3.6M3.5 13h14.25a2.75 2.75 0 1 1-2.6 3.6M3.5 17H9" />,
);

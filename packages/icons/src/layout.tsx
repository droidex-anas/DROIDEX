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
  <path d="M14 4h4.5q1.5 0 1.5 1.5V10m-.5-5.5-6 6M10 20H5.5Q4 20 4 18.5V14m.5 5.5 6-6" />,
);

export const Minimize = createIcon(
  'minimize',
  <path d="M14 4.5V9q0 1 1 1h4.5M20 4l-5.5 5.5M4.5 14H9q1 0 1 1v4.5M4 20l5.5-5.5" />,
);

export const LayoutTemplate = createIcon(
  'layout-template',
  <>
    <rect x="3" y="4" width="18" height="6" rx="2.5" />
    <rect x="3" y="14" width="8" height="6" rx="2.5" />
    <rect x="15" y="14" width="6" height="6" rx="2.5" />
  </>,
);

export const LayoutGrid = createIcon(
  'layout-grid',
  <>
    <rect x="3.5" y="3.5" width="7" height="7" rx="2.25" />
    <rect x="13.5" y="3.5" width="7" height="7" rx="2.25" />
    <rect x="3.5" y="13.5" width="7" height="7" rx="2.25" />
    <rect x="13.5" y="13.5" width="7" height="7" rx="2.25" />
  </>,
);

export const LayoutList = createIcon(
  'layout-list',
  <>
    <rect x="3.5" y="4" width="6" height="6" rx="2" />
    <rect x="3.5" y="14" width="6" height="6" rx="2" />
    <path d="M13.5 7h7M13.5 17h7" />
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

export const Terminal = createIcon('terminal', <path d="M4 6l6 6-6 6m9 0h7" />);

export const SquareTerminal = createIcon(
  'square-terminal',
  <>
    {FRAME}
    <path d="m7.25 9 3.25 3.25-3.25 3.25M13 15.5h3.75" />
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
    <rect x="8.5" y="3" width="7" height="7" rx="2.25" />
    <rect x="3" y="14" width="7" height="7" rx="2.25" />
    <rect x="14" y="14" width="7" height="7" rx="2.25" />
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
  <path d="M4.5 7.5V6q0-1.5 1.5-1.5h12q1.5 0 1.5 1.5v1.5M12 4.5v15m-3.5 0h7" />,
);

export const Picture = createIcon(
  'picture',
  <>
    <rect x="3" y="4" width="18" height="16" rx="4.5" />
    <circle cx="8.5" cy="9.5" r="1.55" fill="currentColor" stroke="none" />
    <path d="m4.5 18.5 8-7.5q2.5-2.25 5 0l3.5 3.5" />
  </>,
);

export const Vector = createIcon(
  'vector',
  <>
    <path d="M6 16c0-8 12 0 12-8" />
    <rect x="3.5" y="16" width="5" height="5" rx="1.25" />
    <rect x="15.5" y="3" width="5" height="5" rx="1.25" />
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
  <path d="M4 11V9q0-3.5 3.5-3.5H20m-3-3 3 3-3 3M20 13v2q0 3.5-3.5 3.5H4m3 3-3-3 3-3" />,
);

// An artboard on the canvas: two rails each way that overrun their corners.
export const Frame = createIcon('frame', <path d="M7 3.5v17m10-17v17M3.5 7h17m-17 10h17" />);

export const Layers = createIcon(
  'layers',
  <path d="M10.5 4.1a3.5 3.5 0 0 1 3 0l6.45 3.1q1.9.95 0 1.9l-6.45 3.1a3.5 3.5 0 0 1-3 0L4.05 9.1q-1.9-.95 0-1.9ZM3.5 12.5l7 3.4a3.5 3.5 0 0 0 3 0l7-3.4M3.5 16.5l7 3.4a3.5 3.5 0 0 0 3 0l7-3.4" />,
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
    <path d="M12 3.75c5.5 0 9 3.25 9 7.25 0 2.5-1.5 3.75-4 3.75h-1.25c-1.5 0-2.1.9-1.6 2.3.8 2.25-.25 3.45-2.65 3.45C6.75 20.5 3 17 3 12.5c0-5 3.75-8.75 9-8.75Z" />
    <path d="M7.25 12h.01M10.5 8.5h.01M15.5 8.75h.01" strokeWidth="2.6" />
  </>,
);

export const PaletteFilled = createIcon(
  'palette-filled',
  <path
    fill="currentColor"
    stroke="none"
    fillRule="evenodd"
    d="M12 3c6 0 10 3.5 10 8 0 3-2 4.5-5 4.5h-1q-1.5 0-1 1.5c.9 2.8-.5 4.25-3.5 4.25C6 21.25 2 17.5 2 12.5 2 7 6.25 3 12 3ZM7.25 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 1 0 0-3ZM10.5 7a1.5 1.5 0 1 0 0 3 1.5 1.5 0 1 0 0-3ZM15.5 7.25a1.5 1.5 0 1 0 0 3 1.5 1.5 0 1 0 0-3Z"
  />,
);

export const MoveHorizontal = createIcon(
  'move-horizontal',
  <path d="M3.5 12h17M7 8.5 3.5 12 7 15.5m10-7 3.5 3.5-3.5 3.5" />,
);

// Motion: three streams, two of them curling off at the end.
export const Wind = createIcon(
  'wind',
  <path d="M3 9h9a3 3 0 1 0-3-3M3 13h14a3 3 0 1 1-3 3M3 17h6" />,
);

export const Diagram = createIcon(
  'diagram',
  <>
    <rect x="3" y="4" width="8" height="6" rx="2" />
    <rect x="13" y="14" width="8" height="6" rx="2" />
    <path d="M7 10v4q0 3 3 3h3M17 14v-4q0-3-3-3h-3" />
  </>,
);

export const Container = createIcon(
  'container',
  <>
    <rect x="3.5" y="4.5" width="17" height="15" rx="3.5" />
    <rect
      x="7"
      y="8"
      width="10"
      height="8"
      rx="1.5"
      fill="currentColor"
      stroke="none"
      opacity=".3"
    />
  </>,
);

export const FormControl = createIcon(
  'form-control',
  <>
    <rect x="3" y="6" width="18" height="12" rx="3.5" />
    <path d="M7 9.5v5m4-2.5h5" />
  </>,
);

export const LineBreak = createIcon(
  'line-break',
  <path d="M4 5h16M4 19h9M20 9v1q0 2-2 2H5m3-3-3 3 3 3" />,
);

export const Condition = createIcon(
  'condition',
  <path d="M10.5 4q1.5-1.5 3 0L20 10.5q1.5 1.5 0 3L13.5 20q-1.5 1.5-3 0L4 13.5q-1.5-1.5 0-3ZM9 12l2 2 4-4" />,
);

export const Rectangle = createIcon(
  'rectangle',
  <rect x="3.5" y="5.5" width="17" height="13" rx="3" />,
);

export const Ellipse = createIcon('ellipse', <ellipse cx="12" cy="12" rx="8.75" ry="7" />);

export const Line = createIcon('line', <path d="M5 19 19 5" />);

export const DrawArrow = createIcon(
  'draw-arrow',
  <path d="M4 17h6q3 0 3-3v-4q0-3 3-3h4m-3.5-3.5L20 7l-3.5 3.5" />,
);

export const StickyNote = createIcon(
  'sticky-note',
  <path d="M8 3.5h8q4.5 0 4.5 4.5v2.5a10 10 0 0 1-10 10H8q-4.5 0-4.5-4.5V8Q3.5 3.5 8 3.5ZM12 20.25V16q0-4 4-4h4.25" />,
);

export const Freehand = createIcon('freehand', <path d="M3 16c4-9 10-16 8-7s-4 13 2 6 1 8 8 0" />);

export const AlignEdgeLeft = createIcon(
  'align-edge-left',
  <>
    <>
      {guide('M4 3V21')}
      {bar(5, 6, 12, 4)}
      {bar(5, 14, 7, 4)}
    </>
  </>,
);

export const AlignMiddleX = createIcon(
  'align-middle-x',
  <>
    <>
      {guide('M12 3V21')}
      {bar(6, 6, 12, 4)}
      {bar(8.5, 14, 7, 4)}
    </>
  </>,
);

export const AlignEdgeRight = createIcon(
  'align-edge-right',
  <>
    <>
      {guide('M20 3V21')}
      {bar(7, 6, 12, 4)}
      {bar(12, 14, 7, 4)}
    </>
  </>,
);

export const AlignEdgeTop = createIcon(
  'align-edge-top',
  <>
    <>
      {guide('M3 4H21')}
      {bar(6, 5, 4, 12)}
      {bar(14, 5, 4, 7)}
    </>
  </>,
);

export const AlignMiddleY = createIcon(
  'align-middle-y',
  <>
    <>
      {guide('M3 12H21')}
      {bar(6, 6, 4, 12)}
      {bar(14, 8.5, 4, 7)}
    </>
  </>,
);

export const AlignEdgeBottom = createIcon(
  'align-edge-bottom',
  <>
    <>
      {guide('M3 20H21')}
      {bar(6, 7, 4, 12)}
      {bar(14, 12, 4, 7)}
    </>
  </>,
);

export const DistributeHorizontal = createIcon(
  'distribute-horizontal',
  <>
    <>
      {bar(4, 5, 3, 14)}
      {bar(10.5, 5, 3, 14)}
      {bar(17, 5, 3, 14)}
    </>
  </>,
);

export const DistributeVertical = createIcon(
  'distribute-vertical',
  <>
    <>
      {bar(5, 4, 14, 3)}
      {bar(5, 10.5, 14, 3)}
      {bar(5, 17, 14, 3)}
    </>
  </>,
);

export const Shadow = createIcon(
  'shadow',
  <>
    <rect x="3.5" y="3.5" width="13" height="13" rx="4" />
    <path
      d="M19 8q2 .75 2 4v5q0 4-4 4h-5q-3.25 0-4-2h5q6 0 6-6Z"
      fill="currentColor"
      stroke="none"
    />
  </>,
);

export const Dimensions = createIcon(
  'dimensions',
  <path d="M4 9V5q0-1 1-1h4m6 0h4q1 0 1 1v4M4 15v4q0 1 1 1h4m6 0h4q1 0 1-1v-4M8.5 8.5l7 7m-4 0h4v-4" />,
);

export const Sections = createIcon(
  'sections',
  <>
    <rect x="3.5" y="4" width="17" height="16" rx="4" />
    <path d="M8 9.5h.01M12 9.5h4M8 14.5h.01M12 14.5h4" />
  </>,
);

export const UnifiedDiff = createIcon(
  'unified-diff',
  <>
    <rect x="3" y="4" width="18" height="16" rx="4" />
    <path d="M3 12h18m-14-4h5m-5 8h9" />
  </>,
);

export const Memory = createIcon(
  'memory',
  <>
    <path d="M5 8q0-4 4-4h6q4 0 4 4v11q0 2-2 1l-5-3-5 3q-2 1-2-1Z" />
    <path d="M9 9h6m-6 3.5h3" />
  </>,
);

export const NewTab = createIcon(
  'new-tab',
  <path d="M3 18h18M5 18V9q0-4 4-4h6q4 0 4 4v9M9.5 11.5h5M12 9v5" />,
);

export const Pictures = createIcon(
  'pictures',
  <>
    <g transform="rotate(-8 9.5 14)">
      <rect x="3" y="8" width="13.5" height="12.5" rx="3.5" />
      <circle cx="7" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <path d="m4 19 5-4.5q1.75-1.5 3.5 0l3.5 3.25" />
    </g>
    <path d="M8 5q.8-2.5 4-2l6 .8q3.5.5 3 4l-.75 5.5q-.25 1.8-1.25 2.5" />
  </>,
);

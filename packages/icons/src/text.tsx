import { createIcon } from './Icon.js';
import { Dot } from './Dot.js';

const HEADING = <path d="M3.75 5.5v13m7.25-13v13M3.75 12H11" />;
const LIST_LINES = <path d="M9.5 6h10.5M9.5 12h10.5M9.5 18h10.5" />;
const SELECTION_CORNERS = (
  <path d="M3.5 8V6.5a3 3 0 0 1 3-3H8m8 0h1.5a3 3 0 0 1 3 3V8m0 8v1.5a3 3 0 0 1-3 3H16m-8 0H6.5a3 3 0 0 1-3-3V16" />
);
const CLIPBOARD = (
  <>
    <path d="M9 5H7.5c-2 0-3 1-3 3v9.5c0 2 1 3 3 3h9c2 0 3-1 3-3V8c0-2-1-3-3-3H15" />
    <rect x="9" y="3" width="6" height="4" rx="1.5" />
  </>
);

// The letter carries the heavier line so it still reads as bold at 14px.
export const Bold = createIcon(
  'bold',
  <path d="M7.5 4.5h5.25a3.75 3.75 0 0 1 0 7.5H7.5Zm0 7.5h6a3.75 3.75 0 0 1 0 7.5h-6Z" />,
  2,
);

export const Italic = createIcon('italic', <path d="M10 4.5h7m-10 15h7m0-15-4 15" />);

export const Heading1 = createIcon(
  'heading1',
  <>
    {HEADING}
    <path d="m15.5 10.5 2.5-1.75V18" />
  </>,
);

export const Heading2 = createIcon(
  'heading2',
  <>
    {HEADING}
    <path d="M15.25 10.5a2.25 2.25 0 1 1 4 1.4L15.25 18h4.5" />
  </>,
);

export const Heading3 = createIcon(
  'heading3',
  <>
    {HEADING}
    <path d="M15.25 9.25h4.25L17 12.5a2.75 2.75 0 1 1-2.2 4.4" />
  </>,
);

export const Quote = createIcon(
  'quote',
  <>
    <path d="M4 10a3.25 3.25 0 1 1 6.5 0q0 5.5-5 7.5M14 10a3.25 3.25 0 1 1 6.5 0q0 5.5-5 7.5" />
    <path d="M4 10a3.25 3.25 0 0 0 6.5 0M14 10a3.25 3.25 0 0 0 6.5 0" />
  </>,
);

export const List = createIcon(
  'list',
  <>
    {LIST_LINES}
    <Dot cx={4.75} cy={6} />
    <Dot cx={4.75} cy={12} />
    <Dot cx={4.75} cy={18} />
  </>,
);

export const ListOrdered = createIcon(
  'list-ordered',
  <path d="M10 7.5h10M10 16.5h10M3.75 6 5.5 5v5M3.5 15a1.65 1.65 0 0 1 3.25.5q0 .75-.85 1.55L3.5 19.5H7" />,
);

export const Table = createIcon(
  'table',
  <>
    <path d="M8 4h8c3.6 0 5 1.4 5 5v6c0 3.6-1.4 5-5 5H8c-3.6 0-5-1.4-5-5V9c0-3.6 1.4-5 5-5Z" />
    <path d="M3 9.5h18M9 9.5V20m6-10.5V20" />
  </>,
);

export const Code = createIcon('code', <path d="M8.5 6.5 3.5 12l5 5.5m7-11 5 5.5-5 5.5" />);

export const Braces = createIcon(
  'braces',
  <path d="M9 4.5c-2 0-3 1-3 2.75v2c0 1.4-.6 2.25-2 2.75 1.4.5 2 1.35 2 2.75v2C6 18.5 7 19.5 9 19.5m6-15c2 0 3 1 3 2.75v2c0 1.4.6 2.25 2 2.75-1.4.5-2 1.35-2 2.75v2c0 1.75-1 2.75-3 2.75" />,
);

export const SquareCode = createIcon(
  'square-code',
  <>
    <path d="M8 4h8c3.6 0 5 1.4 5 5v6c0 3.6-1.4 5-5 5H8c-3.6 0-5-1.4-5-5V9c0-3.6 1.4-5 5-5Z" />
    <path d="m10 9-3 3 3 3m4-6 3 3-3 3" />
  </>,
);

export const TextSelect = createIcon(
  'text-select',
  <>
    {SELECTION_CORNERS}
    <path d="M8 10h8m-8 4h5" />
  </>,
);

export const Scan = createIcon('scan', SELECTION_CORNERS);

export const ClipboardCopy = createIcon(
  'clipboard-copy',
  <>
    {CLIPBOARD}
    <path d="M9 13.5h6m-2.25-2.25L15 13.5l-2.25 2.25" />
  </>,
);

export const ClipboardPaste = createIcon(
  'clipboard-paste',
  <>
    {CLIPBOARD}
    <path d="M12 10.5v6m-2.25-2.25L12 16.5l2.25-2.25" />
  </>,
);

export const Backspace = createIcon(
  'backspace',
  <>
    <path d="M9.4 5.5h8.1c2 0 3 1 3 3v7c0 2-1 3-3 3H9.4c-.9 0-1.6-.3-2.2-1l-3.6-4.2c-.6-.8-.6-1.8 0-2.6l3.6-4.2c.6-.7 1.3-1 2.2-1Z" />
    <path d="m11 9.75 4.5 4.5m0-4.5L11 14.25" />
  </>,
);

export const Scissors = createIcon(
  'scissors',
  <>
    <circle cx="6.25" cy="6.75" r="2.75" />
    <circle cx="6.25" cy="17.25" r="2.75" />
    <path d="M8.3 8.6 20 19M8.3 15.4 20 5" />
  </>,
);

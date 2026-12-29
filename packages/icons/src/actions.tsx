import { createIcon } from './Icon.js';
import { Dot } from './Dot.js';

export const X = createIcon(
  'x',
  <>
    <path d="m6 6 12 12" />
    <path d="m18 6-12 12" />
  </>,
);

// Two short strokes read as a hairline at 14px, so the check carries 2 like the spinner.
export const Check = createIcon('check', <path d="m4.75 13 4.6 4.6L19.25 6.4" />, 2.25);

export const Plus = createIcon(
  'plus',
  <>
    <path d="M12 5.5v13" />
    <path d="M5.5 12h13" />
  </>,
);

export const Minus = createIcon('minus', <path d="M5.5 12h13" />);

export const Ellipsis = createIcon(
  'ellipsis',
  <>
    <Dot cx={5.5} cy={12} />
    <Dot cx={12} cy={12} />
    <Dot cx={18.5} cy={12} />
  </>,
);

export const GripVertical = createIcon(
  'grip-vertical',
  <>
    <Dot cx={9.5} cy={6.5} />
    <Dot cx={14.5} cy={6.5} />
    <Dot cx={9.5} cy={12} />
    <Dot cx={14.5} cy={12} />
    <Dot cx={9.5} cy={17.5} />
    <Dot cx={14.5} cy={17.5} />
  </>,
);

// Two stacked rounded squares; the back one peeks out top-left.
export const Copy = createIcon(
  'copy',
  <>
    <rect x="8" y="8" width="12.5" height="12.5" rx="3.5" />
    <path d="M15.75 5.25C15.2 4 14.1 3.5 12 3.5H8C4.75 3.5 3.5 4.75 3.5 8v4c0 2.1.5 3.2 1.75 3.75" />
  </>,
);

export const Trash = createIcon(
  'trash',
  <path d="M4 6.5h16M9 6.5v-1q0-2 2-2h2q2 0 2 2v1M6 6.5l.7 10.25q.2 3.75 4 3.75h2.6q3.8 0 4-3.75L18 6.5M10 11l.25 5m3.75-5-.25 5" />,
);

const TRAY = <path d="M4 14.5V16q0 4 4 4h8q4 0 4-4v-1.5" />;

export const Download = createIcon(
  'download',
  <>
    <path d="M12 4v10" />
    <path d="m7.75 9.75 4.25 4.25 4.25-4.25" />
    {TRAY}
  </>,
);

export const Upload = createIcon(
  'upload',
  <>
    <path d="M12 14V4" />
    <path d="m7.75 8.25 4.25-4.25 4.25 4.25" />
    {TRAY}
  </>,
);

export const Search = createIcon(
  'search',
  <>
    <circle cx="10.5" cy="10.5" r="7" />
    <path d="m15.5 15.5 5 5" />
  </>,
);

export const Pencil = createIcon(
  'pencil',
  <path d="M15.75 4.5a2.75 2.75 0 0 1 3.9 3.9L9.5 18.55q-.7.7-1.75.95l-3 .65q-1 .2-.8-.8l.65-3q.25-1.05.95-1.75ZM14 6.25l3.9 3.9" />,
);

export const PenLine = createIcon(
  'pen-line',
  <>
    <path d="M13 20.5h7" />
    <path d="m16.3 4.3-9 9c-.45.45-.75.95-.9 1.55l-.6 2.4c-.15.6.15.9.75.75l2.4-.6c.6-.15 1.1-.45 1.55-.9l9-9a2.26 2.26 0 0 0-3.2-3.2Z" />
  </>,
);

export const SquarePen = createIcon(
  'square-pen',
  <>
    <path d="M9.5 4H8C4.8 4 3.5 5.3 3.5 8.5v7c0 3.6 1.4 5 5 5h7c3.2 0 4.5-1.3 4.5-4.5v-1.5" />
    <path d="m16.5 4.3-6.6 6.6c-.45.45-.75.95-.9 1.55l-.6 2.4c-.15.6.15.9.75.75l2.4-.6c.6-.15 1.1-.45 1.55-.9l6.6-6.6a2.26 2.26 0 0 0-3.2-3.2Z" />
  </>,
);

const PIN_HEAD =
  'M14.2 4.2c.75-.85 1.6-.95 2.4-.15l3.35 3.35c.8.8.7 1.65-.15 2.4l-2.5 2.15c-.65.55-1.05 1.3-1.2 2.15l-.45 2.5c-.25 1.4-1.3 1.75-2.3.75L6.65 10.8c-1-1-.65-2.05.75-2.3l2.5-.45c.85-.15 1.6-.55 2.15-1.2Z';

export const Pin = createIcon(
  'pin',
  <>
    <path d={PIN_HEAD} />
    <path d="m10 14-6 6" />
  </>,
);

export const PinOff = createIcon(
  'pin-off',
  <>
    <path d={PIN_HEAD} />
    <path d="m10 14-6 6" />
    <path d="m4 4 16 16" />
  </>,
);

const ARCHIVE_BOX = (
  <>
    <rect x="3.5" y="4" width="17" height="4.5" rx="2" />
    <path d="M4.75 8.5v7.25q0 4.25 4.25 4.25h6q4.25 0 4.25-4.25V8.5" />
  </>
);

export const Archive = createIcon(
  'archive',
  <>
    {ARCHIVE_BOX}
    <path d="M9.5 13h5" />
  </>,
);

export const ArchiveRestore = createIcon(
  'archive-restore',
  <>
    {ARCHIVE_BOX}
    <path d="M12 18.5V12" />
    <path d="M9.5 14.5 12 12l2.5 2.5" />
  </>,
);

export const Crop = createIcon(
  'crop',
  <>
    <path d="M6.5 3v11a3 3 0 0 0 3 3H21" />
    <path d="M3 6.5h11a3 3 0 0 1 3 3V21" />
  </>,
);

// A dropper: rounded bulb top-right, slim tube, teardrop tip bottom-left.
export const Pipette = createIcon(
  'pipette',
  <>
    <path d="M16.7 3.6a2.75 2.75 0 0 1 3.9 3.9l-1.4 1.4" />
    <path d="m13.8 6.5 4.5 4.5" />
    <path d="M13.1 8.2 5.8 15.5a2.4 2.4 0 0 0 0 3.4v0a2.4 2.4 0 0 0 3.4 0l7.3-7.3" />
  </>,
);

export const Play = createIcon(
  'play',
  <path d="M6.5 6.5q0-3 2.65-1.45l9.5 5.5q2.5 1.45 0 2.9l-9.5 5.5Q6.5 20.5 6.5 17.5Z" />,
);

export const Pause = createIcon(
  'pause',
  <path d="M8.25 6.25v11.5m7.5-11.5v11.5" strokeWidth="3.5" />,
);

export const Square = createIcon('square', <rect x="4" y="4" width="16" height="16" rx="4" />);

export const Link = createIcon(
  'link',
  <path d="M9.5 7.25 11.75 5a5.13 5.13 0 0 1 7.25 7.25l-2.25 2.25M14.5 16.75 12.25 19A5.13 5.13 0 0 1 5 11.75L7.25 9.5M9 15l6-6" />,
);

export const ExternalLink = createIcon(
  'external-link',
  <path d="M5.5 18.5 18.5 5.5M8 5.5h9q1.5 0 1.5 1.5v9" />,
);

export const Eye = createIcon(
  'eye',
  <>
    <path d="M3.2 10.5Q6.8 5.75 12 5.75t8.8 4.75q1 1.5 0 3-3.6 4.75-8.8 4.75T3.2 13.5q-1-1.5 0-3Z" />
    <circle cx="12" cy="12" r="3" />
  </>,
);

export const EyeOff = createIcon(
  'eye-off',
  <path d="M10 6q6.5-1.3 10.8 4.5 1 1.5 0 3l-1 1.2M6.35 7.85Q4.5 8.8 3.2 10.5q-1 1.5 0 3Q6.8 18.25 12 18.25q3 0 5-1.25M10 10a3 3 0 0 0 4 4M4 4l16 16" />,
);

export const ListFilter = createIcon('list-filter', <path d="M3.5 6.5h17M7 12h10M10 17.5h4" />);

export const ListPlus = createIcon(
  'list-plus',
  <path d="M3.5 6h17m-17 6h8m-8 6h6M17 12v7m-3.5-3.5h7" />,
);

export const ListTodo = createIcon(
  'list-todo',
  <>
    <path d="m3.5 7 2 2 3.75-4M12.5 7h8M12.5 17h8" />
    <rect x="3.75" y="14.5" width="5" height="5" rx="1.75" />
  </>,
);

export const WrapText = createIcon(
  'wrap-text',
  <path d="M4 5.5h16M4 11.5h13a3.25 3.25 0 0 1 0 6.5h-6m2.75-2.75L11 18l2.75 2.75M4 18h2.5" />,
);

export const AlignLeft = createIcon('align-left', <path d="M4 5.75h16M4 12h10M4 18.25h13" />);

export const SlidersHorizontal = createIcon(
  'sliders-horizontal',
  <>
    <path d="M3.5 7.5H12m6 0h2.5M3.5 16.5H6m6 0h8.5" />
    <circle cx="15" cy="7.5" r="3" />
    <circle cx="9" cy="16.5" r="3" />
  </>,
);

export const Settings = createIcon(
  'settings',
  <>
    <path d="M9.7 4.8c.8-2.4 3.8-2.4 4.6 0 .4 1.2 1.6 1.9 2.85 1.65 2.45-.5 3.95 2.1 2.3 4a2.35 2.35 0 0 0 0 3.1c1.65 1.9.15 4.5-2.3 4-1.25-.25-2.45.45-2.85 1.65-.8 2.4-3.8 2.4-4.6 0-.4-1.2-1.6-1.9-2.85-1.65-2.45.5-3.95-2.1-2.3-4a2.35 2.35 0 0 0 0-3.1c-1.65-1.9-.15-4.5 2.3-4 1.25.25 2.45-.45 2.85-1.65Z" />
    <circle cx="12" cy="12" r="3" />
  </>,
);

export const Wrench = createIcon(
  'wrench',
  <path d="M15.5 3.75a4.75 4.75 0 0 0-4.4 6.55L4.4 17A1.85 1.85 0 0 0 7 19.6l6.7-6.7a4.75 4.75 0 0 0 6.2-5.75L17.25 9.8a1 1 0 0 1-1.4 0L14.2 8.15a1 1 0 0 1 0-1.4l2.65-2.65a4.7 4.7 0 0 0-1.35-.35Z" />,
);

// Save a picture: the frame opens at the corner the arrow leaves through.
export const ImageDown = createIcon(
  'image-down',
  <>
    <path d="M21 9v-.5Q21 4 16.5 4h-9Q3 4 3 8.5v7Q3 20 7.5 20H11M4.5 18.5 12 11.5q1-1 2-1M18 12v8m-3.5-3.5L18 20l3.5-3.5" />
    <circle cx="8.5" cy="9.5" r="1.55" fill="currentColor" stroke="none" />
  </>,
);

/** Figma's five-part mark, drawn in outline to sit with the rest of the set. */
export const Figma = createIcon(
  'figma',
  <>
    <path d="M12 3H9a3 3 0 0 0 0 6h3Z" />
    <path d="M12 3h3a3 3 0 0 1 0 6h-3Z" />
    <path d="M12 9H9a3 3 0 0 0 0 6h3Z" />
    <circle cx="15" cy="12" r="3" />
    <path d="M12 15H9a3 3 0 1 0 3 3Z" />
  </>,
);

export const Task = createIcon(
  'task',
  <>
    <rect x="4" y="4" width="16" height="16" rx="4.5" />
    <path d="m8 12 2.75 2.75L16 9" />
  </>,
);

export const Plan = createIcon(
  'plan',
  <>
    <rect x="4.5" y="4.5" width="15" height="16" rx="3.5" />
    <path d="M9 3v3m6-3v3M8.5 11h7m-7 4h4" />
  </>,
);

export const Backlog = createIcon(
  'backlog',
  <path d="M4 5h16M4 10h16M4 15h7m2 1 3.5 4 3.5-4m-3.5-4v8" />,
);

export const Specification = createIcon(
  'specification',
  <>
    <path d="M11 3.5H8q-4 0-4 4v9q0 4 4 4h8q4 0 4-4V13M8 11h3m-3 5h8" />
    <path d="M17.5 3q.5 3 3.5 3.5-3 .5-3.5 3.5Q17 7 14 6.5 17 6 17.5 3Z" />
  </>,
);

export const SortRecent = createIcon(
  'sort-recent',
  <path d="M4 5h10M4 10h7m-7 5h4M17 19V6m-3.5 3.5L17 6l3.5 3.5" />,
);

export const SortOldest = createIcon(
  'sort-oldest',
  <path d="M4 5h10M4 10h7m-7 5h4M17 6v13m-3.5-3.5L17 19l3.5-3.5" />,
);

export const SortName = createIcon(
  'sort-name',
  <path d="M3 17 7.5 6 12 17m-7.5-3.5h6M17.5 6v12M14 14.5l3.5 3.5 3.5-3.5" />,
);

export const Paperclip = createIcon(
  'paperclip',
  <path d="M19.75 10 11 18.75a5 5 0 0 1-7-7L12 3.8a3.5 3.5 0 0 1 5 5l-8 8a2 2 0 0 1-2.8-2.8l7-7" />,
);

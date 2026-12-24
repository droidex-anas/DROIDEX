import { createIcon } from './Icon.js';
import { Dot } from './Dot.js';

const RING = <circle cx="12" cy="12" r="8.5" />;

export const Spinner = createIcon(
  'spinner',
  <>
    <path d="M21 12a9 9 0 1 1-9-9" />
    <path d="M15 3.51a9 9 0 0 1 5.49 5.49" opacity=".22" />
  </>,
  2,
);

export const AlertTriangle = createIcon(
  'alert-triangle',
  <>
    <path d="M10.3 4.4 3.2 16.8a2 2 0 0 0 1.7 3h14.2a2 2 0 0 0 1.7-3L13.7 4.4a2 2 0 0 0-3.4 0Z" />
    <path d="M12 9.5v4" />
    <Dot cx={12} cy={16.75} />
  </>,
);

export const CircleAlert = createIcon(
  'circle-alert',
  <>
    {RING}
    <path d="M12 8v4.5" />
    <Dot cx={12} cy={16} />
  </>,
);

export const Circle = createIcon('circle', RING);

export const CircleInfo = createIcon(
  'circle-info',
  <>
    {RING}
    <path d="M11 11.5h1v5m-1.5 0h3" />
    <Dot cx={12} cy={7.75} />
  </>,
);

export const CircleCheck = createIcon(
  'circle-check',
  <>
    {RING}
    <path d="M7.75 12.1 10.65 15 16.25 9" strokeWidth="2" />
  </>,
);

export const CirclePause = createIcon(
  'circle-pause',
  <>
    {RING}
    <path d="M9.75 9v6m4.5-6v6" strokeWidth="2.25" />
  </>,
);

export const CircleUser = createIcon(
  'circle-user',
  <>
    {RING}
    <circle cx="12" cy="9.75" r="2.75" />
    <path d="M6.25 18.25c1.5-4.75 10-4.75 11.5 0" />
  </>,
);

// A portrait shape, so it fills a 16 x 20 keyline to read as large as the
// set's square and landscape glyphs.
const BELL =
  'M5.7 8.39a6.3 6.3 0 0 1 12.6 0v3.06c0 1.08.3 1.92.96 2.88l.72 1.02c.78 1.14.24 2.04-1.14 2.04H5.16c-1.38 0-1.92-.9-1.14-2.04l.72-1.02c.66-.96.96-1.8.96-2.88Z';
const BELL_CLAPPER = <path d="M9 19.79a3.18 3.18 0 0 0 6 0" />;

export const Bell = createIcon(
  'bell',
  <>
    <path d={BELL} />
    {BELL_CLAPPER}
  </>,
);

export const Clock = createIcon(
  'clock',
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7v5l3.75 2.25" />
  </>,
);

export const History = createIcon(
  'history',
  <path d="M4 9a8.5 8.5 0 1 1-.25 5M4 4.5V9h4.5M12 7.5V12l3 2" />,
);

export const Activity = createIcon(
  'activity',
  <path d="M3 19v-5m6 5V7m6 12v-8m6 8V5" strokeWidth="2.25" />,
);

// A plump bolt: the same zigzag silhouette, but every tip is a soft arc.
export const Zap = createIcon(
  'zap',
  <path d="M13.3 3.5 5.9 13.4a.55.55 0 0 0 .45.85h4.75l-1.35 5.3a.55.55 0 0 0 .95.45l7.4-9.9a.55.55 0 0 0-.45-.85h-4.75l1.35-5.3a.55.55 0 0 0-.95-.45Z" />,
);

// Capsule body, stubby angled legs, hooked antennae: a friendly beetle.
export const Bug = createIcon(
  'bug',
  <>
    <rect x="7" y="7" width="10" height="13" rx="5" />
    <path d="M9 7.5 7.25 4m7.75 3.5L16.75 4M7 11 4 9m3 5H3.5m4.5 3-3 2M17 11l3-2m-3 5h3.5M16 17l3 2m-7-7v7.5" />
  </>,
);

export const ShieldCheck = createIcon(
  'shield-check',
  <>
    <path d="M10.6 4.1 6.4 5.8c-.85.35-1.2.95-1.2 1.9v3.8c0 3.9 2.4 6.9 5.5 8.4.9.45 1.7.45 2.6 0 3.1-1.5 5.5-4.5 5.5-8.4V7.7c0-.95-.35-1.55-1.2-1.9l-4.2-1.7c-.95-.4-1.85-.4-2.8 0Z" />
    <path d="m9 11.8 2.2 2.2 4-4.2" />
  </>,
);

export const ThumbsUp = createIcon(
  'thumbs-up',
  <path d="M7.5 10.5h-2a2 2 0 0 0-2 2V18a2 2 0 0 0 2 2h11a2.3 2.3 0 0 0 2.3-1.8l1.3-6.5A2.3 2.3 0 0 0 17.8 9h-4.3l.8-4.1a1.9 1.9 0 0 0-3.5-1.1L7.5 10.5V20" />,
);

export const ThumbsDown = createIcon(
  'thumbs-down',
  <path d="M7.5 13.5h-2a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h11a2.3 2.3 0 0 1 2.3 1.8l1.3 6.5A2.3 2.3 0 0 1 17.8 15h-4.3l.8 4.1a1.9 1.9 0 0 1-3.5 1.1L7.5 13.5V4" />,
);

export const KeyRound = createIcon(
  'key-round',
  <>
    <path d="M10.5 10.5a5.25 5.25 0 1 1 3 3l-2.25 2.25H9v2.5H6.5v2.25H3.75v-3.25Z" />
    <circle cx="16.5" cy="7.5" r="1.25" stroke="none" fill="currentColor" />
  </>,
);

export const Hash = createIcon('hash', <path d="M10 4 7 20M17 4l-3 16M4.5 9H21M3 15h16.5" />);

export const Sun = createIcon(
  'sun',
  <>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 3v2" />
    <path d="M12 19v2" />
    <path d="M3 12h2" />
    <path d="M19 12h2" />
    <path d="m5.6 5.6 1.4 1.4" />
    <path d="m17 17 1.4 1.4" />
    <path d="m5.6 18.4 1.4-1.4" />
    <path d="m17 7 1.4-1.4" />
  </>,
);

// Six arms with one open pair of tips on each, all that survives at 14px.
export const Snowflake = createIcon(
  'snowflake',
  <path d="M12 3v18M4.21 7.5l15.58 9M4.21 16.5l15.58-9M9.5 4.6 12 7.1l2.5-2.5M9.5 19.4l2.5-2.5 2.5 2.5M4.34 10.46l3.42-.92-.92-3.41M17.16 17.87l-.92-3.41 3.42-.92M4.34 13.54l3.42.92-.92 3.41M17.16 6.13l-.92 3.41 3.42.92" />,
);

export const Moon = createIcon(
  'moon',
  <path d="M10.25 3.75A8.5 8.5 0 1 0 20.25 13.75 7 7 0 0 1 10.25 3.75Z" />,
);

export const Globe = createIcon(
  'globe',
  <>
    {RING}
    <ellipse cx="12" cy="12" rx="3.5" ry="8.5" />
    <path d="M3.5 12h17" />
  </>,
);

export const Lock = createIcon(
  'lock',
  <>
    <rect x="4.75" y="10" width="14.5" height="10.5" rx="3.25" />
    <path d="M8 10V7.5a4 4 0 0 1 8 0V10m-4 4v2.5" />
  </>,
);

export const ImageOff = createIcon(
  'image-off',
  <>
    <path d="M9 4h7.5Q21 4 21 8.5V15M3 8.5v7Q3 20 7.5 20H15M5 18.75l6.25-6M3.5 3.5l17 17" />
    <circle cx="15.75" cy="9" r="1.5" fill="currentColor" stroke="none" />
  </>,
);

export const MousePointer = createIcon(
  'mouse-pointer',
  <path d="M6 4.4c-1.3-.5-2.1.3-1.6 1.6l5 13.2c.45 1.2 1.8 1.2 2.25 0l1.55-4.6a2.2 2.2 0 0 1 1.4-1.4l4.6-1.55c1.2-.45 1.2-1.8 0-2.25Z" />,
);

export const MousePointerSquareDashed = createIcon(
  'mouse-pointer-square-dashed',
  <>
    <path d="M8.5 4h-2A2.5 2.5 0 0 0 4 6.5v2" />
    <path d="M4 12.5v2A2.5 2.5 0 0 0 6.5 17h2" />
    <path d="M12.5 4h2A2.5 2.5 0 0 1 17 6.5v2" />
    <path d="M12.7 11.4c-1-.35-1.65.3-1.3 1.3l2.7 7.2c.35.9 1.3.9 1.65 0l1.1-3.05 3.05-1.1c.9-.35.9-1.3 0-1.65Z" />
  </>,
);

export const CircleDashed = createIcon(
  'circle-dashed',
  <circle cx="12" cy="12" r="8.5" pathLength="60" strokeDasharray="6 4" />,
);

export const CircleCheckFilled = createIcon(
  'circle-check-filled',
  <path
    fill="currentColor"
    stroke="none"
    fillRule="evenodd"
    d="M12 2.625a9.375 9.375 0 1 1 0 18.75 9.375 9.375 0 1 1 0-18.75ZM7.04 12.81l2.9 2.9a1 1 0 0 0 1.44-.03l5.6-6a1 1 0 0 0-1.46-1.36l-4.9 5.24-2.16-2.17a1 1 0 0 0-1.42 1.42Z"
  />,
);

export const CirclePlay = createIcon(
  'circle-play',
  <>
    {RING}
    <path
      d="M9.75 9.4q0-1.5 1.3-.75l4.6 2.65q1.2.7 0 1.4l-4.6 2.65q-1.3.75-1.3-.75Z"
      fill="currentColor"
      stroke="none"
    />
  </>,
);

export const CirclePlayFilled = createIcon(
  'circle-play-filled',
  <path
    fill="currentColor"
    stroke="none"
    fillRule="evenodd"
    d="M12 2.75a9.25 9.25 0 1 1 0 18.5 9.25 9.25 0 0 1 0-18.5Zm-1.4 5.4c-.7-.45-1.6.05-1.6.9v5.9c0 .85.9 1.35 1.6.9l4.9-2.95a1.05 1.05 0 0 0 0-1.8Z"
  />,
);

const CLOUD =
  'M7.25 18.5a4.25 4.25 0 0 1-.55-8.46 5.65 5.65 0 0 1 11.1-.75 4.65 4.65 0 0 1-.05 9.21Z';

export const Cloud = createIcon('cloud', <path d={CLOUD} />);

export const CloudFilled = createIcon('cloud-filled', <path d={CLOUD} fill="currentColor" />);

export const BellFilled = createIcon(
  'bell-filled',
  <>
    <path fill="currentColor" d={BELL} />
    {BELL_CLAPPER}
  </>,
);

export const AlertTriangleFilled = createIcon(
  'alert-triangle-filled',
  <path
    fill="currentColor"
    stroke="none"
    fillRule="evenodd"
    d="M9.65 4.03 2.55 16.43a2.75 2.75 0 0 0 2.35 4.12h14.2a2.75 2.75 0 0 0 2.35-4.12l-7.1-12.4a2.75 2.75 0 0 0-4.7 0ZM12 8.75a.75.75 0 0 0-.75.75v4a.75.75 0 0 0 1.5 0v-4a.75.75 0 0 0-.75-.75Zm0 7a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"
  />,
);

// A streak: one flame with a soft inner lick.
export const Flame = createIcon(
  'flame',
  <path d="M12 3.5c.5 2.75 2 4.25 3.75 6C17.5 11.25 18.5 13 18.5 15a6.5 6.5 0 0 1-13 0c0-1.75.75-3.25 2-4.5.25 1.5 1 2.5 2.25 3-.5-3.5.25-7 2.25-10Z" />,
);

export const CircleAlertFilled = createIcon(
  'circle-alert-filled',
  <path
    fill="currentColor"
    stroke="none"
    fillRule="evenodd"
    d="M12 2.625a9.375 9.375 0 1 1 0 18.75 9.375 9.375 0 1 1 0-18.75ZM11 7.75v4.75a1 1 0 0 0 2 0V7.75a1 1 0 0 0-2 0ZM12 15a1.15 1.15 0 1 0 0 2.3 1.15 1.15 0 1 0 0-2.3Z"
  />,
);

export const CircleHalf = createIcon(
  'circle-half',
  <>
    {RING}
    <path d="M12 3.5a8.5 8.5 0 0 1 0 17Z" fill="currentColor" stroke="none" />
  </>,
);

export const CircleDot = createIcon(
  'circle-dot',
  <>
    {RING}
    <circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" />
  </>,
);

export const SetupRequired = createIcon(
  'setup-required',
  <>
    <circle cx="12" cy="12" r="8.5" pathLength="48" strokeDasharray="3 3" />
    <circle cx="12" cy="12" r="2" fill="currentColor" stroke="none" />
  </>,
);

export const Queued = createIcon('queued', <path d="M4 5h16M4 12h8M4 19h8M16 10.5l4.5 5L16 20" />);

export const Sleep = createIcon('sleep', <path d="M3 12h7l-7 8h7m3.5-16H21l-7.5 8H21" />);

export const Privacy = createIcon(
  'privacy',
  <path d="M10.5 3.5 6 5.25q-1.5.6-1.5 2.25v4q0 5.75 6.25 9a2.7 2.7 0 0 0 2.5 0q6.25-3.25 6.25-9v-4q0-1.65-1.5-2.25L13.5 3.5a4.5 4.5 0 0 0-3 0Z" />,
);

export const Background = createIcon(
  'background',
  <>
    <rect x="3.5" y="4" width="17" height="16" rx="4" />
    <path d="m7.5 10 2.5 2.5-2.5 2.5m5 0h4M4 8h16" />
  </>,
);

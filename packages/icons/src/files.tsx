import { createIcon, SOFT_FILL } from './Icon.js';

// A sheet with one corner cut. There is no fold line: at 14px it is one stroke
// too many. A file with a language wears that language's mark (languages.tsx),
// never a small mark inside a sheet.
const SHEET = (
  <path d="M8.75 3.5h5.1c.75 0 1.35.25 1.9.8l2.45 2.45c.55.55.8 1.15.8 1.9v8.1c0 2.6-1.15 3.75-3.75 3.75h-6.5C6.15 20.5 5 19.35 5 16.75v-9.5C5 4.65 6.15 3.5 8.75 3.5Z" />
);

export const File = createIcon('file', SHEET);

export const FileText = createIcon(
  'file-text',
  <>
    {SHEET}
    <path d="M8.5 10.5h7m-7 4.5h4.5" />
  </>,
);

export const FileDiff = createIcon(
  'file-diff',
  <>
    {SHEET}
    <path d="M12 8v5m-2.5-2.5h5m-5 6h5" />
  </>,
);

export const Files = createIcon(
  'files',
  <>
    <path d="M11.25 3.5h4.1c.75 0 1.35.25 1.9.8l2.2 2.2c.55.55.8 1.15.8 1.9v5.85c0 2.35-1 3.5-3.25 3.5h-5.75C9 17.75 8 16.6 8 14.25V7c0-2.35 1-3.5 3.25-3.5Z" />
    <path d="M4.25 8v8.75c0 2.6 1.15 3.75 3.75 3.75h6.75" />
  </>,
);

export const Video = createIcon(
  'video',
  <>
    <rect x="3" y="4.75" width="18" height="14.5" rx="4.5" />
    <path
      d="M10 10.1q0-1.5 1.3-.75l3.35 1.95q1.2.7 0 1.4l-3.35 1.95q-1.3.75-1.3-.75Z"
      fill="currentColor"
      stroke="none"
    />
  </>,
);

export const Music = createIcon(
  'music',
  <>
    <circle cx="6.75" cy="17" r="2.75" />
    <circle cx="16.75" cy="15" r="2.75" />
    <path d="M9.5 17V7.6c0-1.15.6-1.85 1.7-2.1l6.2-1.4c1.35-.3 2.1.3 2.1 1.65V15" />
  </>,
);

// The folder shares the sheet's soft corners, and its tab eases into the body.
// A folder holds things, so its body carries the soft tone.
const FOLDER =
  'M3.5 16.25V7.75c0-1.6.75-2.25 2.25-2.25H8.6c.75 0 1.25.2 1.75.7l1.15 1.15c.5.5 1 .65 1.75.65h4.25c2.1 0 3 .95 3 3v5.25c0 2.3-.9 3.25-3 3.25h-11c-2.1 0-3-.95-3-3.25Z';
const FOLDER_OPEN_BACK =
  'M3.5 16.5V7.75c0-1.6.75-2.25 2.25-2.25H8.6c.75 0 1.25.2 1.75.7l1.15 1.15c.5.5 1 .65 1.75.65h3c1.55 0 2.25.7 2.25 2.25V11';
const FOLDER_OPEN_FRONT =
  'M6.35 12.95c.35-.95 1.05-1.45 2.15-1.45h11.4c1.1 0 1.55.6 1.2 1.6l-1.35 3.95c-.6 1.7-1.55 2.45-3.25 2.45H5.6c-1.4 0-2.05-.8-1.6-2.1Z';

export const Folder = createIcon('folder', <path d={FOLDER} {...SOFT_FILL} />);
export const FolderFilled = createIcon('folder-filled', <path d={FOLDER} fill="currentColor" />);

export const FolderOpen = createIcon(
  'folder-open',
  <>
    <path d={FOLDER_OPEN_BACK} />
    <path d={FOLDER_OPEN_FRONT} {...SOFT_FILL} />
  </>,
);

export const FolderOpenFilled = createIcon(
  'folder-open-filled',
  <>
    <path d={FOLDER_OPEN_BACK} />
    <path d={FOLDER_OPEN_FRONT} fill="currentColor" />
  </>,
);

export const FolderPlus = createIcon(
  'folder-plus',
  <path d="M9.5 20H7q-4 0-4-4V8q0-4 4-4h1.75q1.25 0 2.25 1l1 1q.8.75 2 .75h3q4 0 4 4v.25H3M17.5 14v7M14 17.5h7" />,
);

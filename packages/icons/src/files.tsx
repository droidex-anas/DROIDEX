import { createIcon, SOFT_FILL } from './Icon.js';

// A sheet with one corner cut. There is no fold line: at 14px it is one stroke
// too many. A file's kind is drawn by its own mark (Code, Braces, Terminal), not
// by a small mark inside a sheet.
const SHEET = (
  <path d="M8.75 3.5h5.1c.75 0 1.35.25 1.9.8l2.45 2.45c.55.55.8 1.15.8 1.9v8.1c0 2.6-1.15 3.75-3.75 3.75h-6.5C6.15 20.5 5 19.35 5 16.75v-9.5C5 4.65 6.15 3.5 8.75 3.5Z" />
);

export const File = createIcon('file', SHEET);

export const FileText = createIcon(
  'file-text',
  <>
    {SHEET}
    <path d="M8.75 10.5h6.5m-6.5 3h6.5m-6.5 3h3.5" />
  </>,
);

export const FileDiff = createIcon(
  'file-diff',
  <>
    {SHEET}
    <path d="M12 9.75v4.5m-2.25-2.25h4.5m-4.5 5h4.5" />
  </>,
);

export const Files = createIcon(
  'files',
  <>
    <path d="M11.25 3.5h4.1c.75 0 1.35.25 1.9.8l2.2 2.2c.55.55.8 1.15.8 1.9v5.85c0 2.35-1 3.5-3.25 3.5h-5.75C9 17.75 8 16.6 8 14.25V7c0-2.35 1-3.5 3.25-3.5Z" />
    <path d="M4.25 8v8.75c0 2.6 1.15 3.75 3.75 3.75h6.75" />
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
  <>
    <path d={FOLDER} />
    <path d="M12 11.25v5m-2.5-2.5h5" />
  </>,
);

export const FolderMinus = createIcon(
  'folder-minus',
  <>
    <path d={FOLDER} />
    <path d="M9.5 13.75h5" />
  </>,
);

export const FolderSearch = createIcon(
  'folder-search',
  <>
    <path d={FOLDER} />
    <circle cx="11.6" cy="13.4" r="2.3" />
    <path d="m13.35 15.15 1.65 1.65" />
  </>,
);

export const FolderGit = createIcon(
  'folder-git',
  <>
    <path d={FOLDER} />
    <circle cx="12" cy="13.75" r="1.9" />
    <path d="M7.5 13.75h2.6m3.8 0h2.6" />
  </>,
);

export const FolderCode = createIcon(
  'folder-code',
  <>
    <path d={FOLDER} />
    <path d="m10.25 11.75-2 2 2 2m3.5-4 2 2-2 2" />
  </>,
);

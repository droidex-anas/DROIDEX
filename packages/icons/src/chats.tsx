import { createIcon, SOFT_FILL } from './Icon.js';

// A project is one goal that a lead and its crew work toward: a flag planted on it.
export const Project = createIcon(
  'project',
  <>
    <path d="M5 20.5v-16" />
    <path d="M5 5c5-3 8.5 2 14 0v9c-5.5 2-9-3-14 0Z" {...SOFT_FILL} />
  </>,
);

// A recurring action. The clock with a back arrow belongs to History.
export const Automation = createIcon(
  'automation',
  <>
    <path d="M17.5 5.5A8.5 8.5 0 0 0 3.5 12v2m3 4.5a8.5 8.5 0 0 0 14-6.5v-2M3.5 14l-2-3m2 3 3-2m14-2 2 3m-2-3-3 2" />
    <path d="M13.25 6.75 8.5 13H12l-1 4.25 4.75-6.5H12Z" stroke="none" fill="currentColor" />
  </>,
);

// Every chat icon is the same bubble: the DROIDEX block with its tail drawn out
// of one corner. What differs is only what sits inside it.
const CHAT =
  'M9 4.5h6c3.6 0 5.5 1.9 5.5 5.5v2c0 3.6-1.9 5.5-5.5 5.5H9.6c-.6 0-1.1.15-1.6.5l-2.9 1.9c-.7.45-1.6-.05-1.6-.85V10c0-3.6 1.9-5.5 5.5-5.5Z';

export const Chat = createIcon('chat', <path d={CHAT} />);
export const ChatFilled = createIcon('chat-filled', <path d={CHAT} fill="currentColor" />);

export const ChatText = createIcon(
  'chat-text',
  <>
    <path d={CHAT} />
    <path d="M7.75 9h8.5m-8.5 4h5" />
  </>,
);

// A quick chat that belongs to no workspace. Round, unlike the others, so it is
// never read as "add to this chat".
export const ChatPlus = createIcon(
  'chat-plus',
  <>
    <path d="M12 3.5c-5 0-8.5 3.45-8.5 8.25 0 1.6.4 3.05 1.15 4.3l-.9 3.1c-.15.5.3.9.8.75l3.1-.85c1.3.65 2.75.95 4.35.95 5 0 8.5-3.45 8.5-8.25S17 3.5 12 3.5Z" />
    <path d="M12 8v7.5m-3.75-3.75h7.5" />
  </>,
);

// A second chat beside the first: the front bubble carries the soft tone, and
// the back one stops where it begins.
export const SideChat = createIcon(
  'side-chat',
  <>
    <path d="M15.5 7.4C15.2 5 13.9 4 11.25 4h-3C4.9 4 3.5 5.4 3.5 8.75v5.6c0 .6.65.95 1.15.6L7 13.4" />
    <path
      d="M13 9.5h3.25c2.9 0 4.25 1.35 4.25 4.25v5.6c0 .65-.7 1-1.25.65L17 18.5c-.4-.3-.85-.4-1.35-.4H13c-2.9 0-4.25-1.35-4.25-4.25v-.1c0-2.9 1.35-4.25 4.25-4.25Z"
      {...SOFT_FILL}
    />
  </>,
);

// Add a reaction: a smiling face, open at its top right where the plus sits.
export const SmilePlus = createIcon(
  'smile-plus',
  <>
    <path d="M11.5 4a8.5 8.5 0 1 0 8.5 8.5" />
    <path d="M8.5 15q3 2.75 6 0" />
    <circle cx="9" cy="10.5" r="1" fill="currentColor" stroke="none" />
    <circle cx="14" cy="10.5" r="1" fill="currentColor" stroke="none" />
    <path d="M19 2.5v5M16.5 5h5" />
  </>,
);

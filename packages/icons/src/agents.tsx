import { createIcon, SOFT_FILL } from './Icon.js';

// A droid's head: one soft block, an antenna and two upright eyes. It stands
// for any agent, whichever harness or model runs it.
const AGENT_ANTENNA = <path d="M12 3.5V7" />;
const AGENT_EYES = <path d="M9.5 11.5v3m5-3v3" />;

export const Agent = createIcon(
  'agent',
  <>
    {AGENT_ANTENNA}
    <path d="M9 7h6c3.2 0 4.5 1.3 4.5 4.5v3c0 3.2-1.3 4.5-4.5 4.5H9c-3.2 0-4.5-1.3-4.5-4.5v-3C4.5 8.3 5.8 7 9 7Z" />
    {AGENT_EYES}
  </>,
);

export const AgentFilled = createIcon(
  'agent-filled',
  <>
    {AGENT_ANTENNA}
    <path
      fill="currentColor"
      stroke="none"
      fillRule="evenodd"
      d="M9 6.25h6c3.7 0 5.25 1.55 5.25 5.25v3c0 3.7-1.55 5.25-5.25 5.25H9c-3.7 0-5.25-1.55-5.25-5.25v-3c0-3.7 1.55-5.25 5.25-5.25Zm.5 4.5a.75.75 0 0 0-.75.75v3a.75.75 0 0 0 1.5 0v-3a.75.75 0 0 0-.75-.75Zm5 0a.75.75 0 0 0-.75.75v3a.75.75 0 0 0 1.5 0v-3a.75.75 0 0 0-.75-.75Z"
    />
  </>,
);

// An agent started by another one: the same head, hanging off its parent's rail.
export const Subagent = createIcon(
  'subagent',
  <>
    <path d="M4.5 3.5V11a4 4 0 0 0 4 4h1.5" />
    <path d="M14 10.5h3c2.5 0 3.5 1 3.5 3.5v2c0 2.5-1 3.5-3.5 3.5h-3c-2.5 0-3.5-1-3.5-3.5v-2c0-2.5 1-3.5 3.5-3.5Z" />
    <path d="M14 14v2m3-2v2" />
  </>,
);

// A project is one goal that a lead and its crew work toward: a flag planted on it.
export const Project = createIcon(
  'project',
  <>
    <path d="M6 20.5v-16" />
    <path d="M6 5h9.9c1.1 0 1.6 1.2.9 2L14.6 9.5l2.2 2.5c.7.8.2 2-.9 2H6" {...SOFT_FILL} />
  </>,
);

// A clock that comes round again: work that runs on a schedule without being asked.
export const Automation = createIcon(
  'automation',
  <>
    <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3l2.2 2.2" />
    <path d="M19.5 4.5v4.4h-4.4" />
    <path d="M12 8v4l2.5 1.5" />
  </>,
);

// Every chat icon is the same bubble: the DROIDEX block with its tail drawn out
// of one corner. What differs is only what sits inside it.
const CHAT =
  'M9 4.5h6c3.6 0 5.5 1.9 5.5 5.5v2c0 3.6-1.9 5.5-5.5 5.5H9.6c-.6 0-1.1.15-1.6.5l-2.9 1.9c-.7.45-1.6-.05-1.6-.85V10c0-3.6 1.9-5.5 5.5-5.5Z';

export const Chat = createIcon('chat', <path d={CHAT} />);
export const ChatFilled = createIcon('chat-filled', <path d={CHAT} fill="currentColor" />);

export const ChatPlus = createIcon(
  'chat-plus',
  <>
    <path d={CHAT} />
    <path d="M12 8v6m-3-3h6" />
  </>,
);

export const ChatText = createIcon(
  'chat-text',
  <>
    <path d={CHAT} />
    <path d="M8.5 9.25h7m-7 3.5h4" />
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

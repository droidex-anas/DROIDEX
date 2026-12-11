import * as actions from '../dist/actions.js';
import * as arrows from '../dist/arrows.js';
import * as files from '../dist/files.js';
import * as languages from '../dist/languages.js';
import * as git from '../dist/git.js';
import * as layout from '../dist/layout.js';
import * as status from '../dist/status.js';
import * as skills from '../dist/skills.js';
import * as knowledge from '../dist/knowledge.js';
import * as voice from '../dist/voice.js';
import * as modes from '../dist/modes.js';
import * as computer from '../dist/computer.js';
import * as chats from '../dist/chats.js';
import * as text from '../dist/text.js';
import { meanings } from './meanings.mjs';

const groups = {
  Chats: chats,
  Skills: skills,
  Knowledge: knowledge,
  Voice: voice,
  Modes: modes,
  Computer: computer,
  Status: status,
  Actions: actions,
  Arrows: arrows,
  Text: text,
  Files: files,
  Languages: languages,
  Git: git,
  Layout: layout,
};

export const catalog = Object.entries(groups).flatMap(([category, icons]) =>
  Object.entries(icons).map(([name, component]) => ({
    name,
    category,
    component,
    meaning: meanings[name.replace(/Filled$/, '')],
    slug: name.replace(/[A-Z]/g, (letter, index) => `${index ? '-' : ''}${letter.toLowerCase()}`),
    variant: name.endsWith('Filled') ? 'filled' : 'outline',
  })),
);

export const featured = [
  { name: 'Skill', label: 'Skills', tone: 'rose' },
  { name: 'Hierarchy', label: 'Workflows', tone: 'green' },
  { name: 'Ghost', label: 'Agents', tone: 'orange' },
  { name: 'Chat', label: 'Conversations', tone: 'blue' },
  { name: 'ConnectedNodes', label: 'Connections', tone: 'sand' },
  { name: 'Gauge', label: 'Performance', tone: 'violet' },
  { name: 'AlertTriangle', label: 'Attention', tone: 'amber' },
  { name: 'Visualize', label: 'Visualize', tone: 'pink' },
  { name: 'Mic', label: 'Dictation', tone: 'teal' },
  { name: 'VoiceWave', label: 'Voice mode', tone: 'teal' },
];

// The Bot kit: a page of its own in dev (`npm run bot-kit`), never part of the
// app's build. docs/design-system/bot-kit.md says how to use it.

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'framer-motion';
import { HoverTips } from '../components/ui/HoverTips';
import Toaster from '../components/ui/Toaster';
import { StoreProvider } from '../hooks/useStore';
import { BotKit } from './BotKit';
import { MenuBarPanel } from '../menu-bar/MenuBarPanel';
import { samplePanel } from './samplePanel';
import { startSampleBot } from './sampleBot';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-600.css';
import '../../packages/icons/src/styles.css';
import '../index.css';
import '../menu-bar/menuBar.css';

startSampleBot();
const panel = samplePanel();

const root = document.getElementById('root');
if (!root) throw new Error('The kit’s root element is missing.');

createRoot(root).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <StoreProvider role={panel ? 'companion' : 'main'}>
        {panel ? <MenuBarPanel api={panel} /> : <BotKit />}
        <HoverTips />
        <Toaster />
      </StoreProvider>
    </MotionConfig>
  </StrictMode>,
);

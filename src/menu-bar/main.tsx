// The panel under the bot's menu bar icon: a small window of its own over the
// same app state, which it reads and never saves.

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'framer-motion';
import { HoverTips } from '../components/ui/HoverTips';
import Toaster from '../components/ui/Toaster';
import { StoreProvider } from '../hooks/useStore';
import { bridge } from '../lib/bridge';
import { connect } from '../lib/commands';
import { menuBarApi } from '../lib/menuBar';
import { MenuBarPanel } from './MenuBarPanel';
import './menuBar.css';

const root = document.getElementById('root');
if (!root) throw new Error('The menu bar panel’s root element is missing.');

const api = menuBarApi();
if (!api) throw new Error('The menu bar panel opened where there is no menu bar.');

bridge.onReconnected(() => {
  connect();
});

createRoot(root).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <StoreProvider role="companion">
        <MenuBarPanel api={api} />
        <HoverTips />
        <Toaster />
      </StoreProvider>
    </MotionConfig>
  </StrictMode>,
);

// After the store listens, so it misses nothing of what the sidecar sends first.
void bridge.start().then(() => {
  connect();
});

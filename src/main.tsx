import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionConfig } from 'framer-motion';
import { initialState, StoreProvider } from './hooks/useStore';
import { initializeRendererDiagnostics } from './lib/rendererDiagnostics';
import {
  getRendererPerfSnapshot,
  noteRendererHtmlLoaded,
  startRendererPerfObservers,
} from './lib/rendererPerf';
import { applyTheme } from './lib/theme';
import { VoiceProvider } from './features/voice/VoiceProvider';
import { HoverTips } from './components/ui/HoverTips';
import App from './App';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-600.css';
import '../packages/icons/src/styles.css';
import './index.css';

if (window.droidex) void initializeRendererDiagnostics();

// Perf phase 0 instrumentation: long-task tracking plus a console-accessible
// snapshot (`window.__droidexPerf.getSnapshot()`) for live diagnosis.
noteRendererHtmlLoaded();
startRendererPerfObservers();
window.__droidexPerf = { getSnapshot: getRendererPerfSnapshot };

// Apply the persisted theme BEFORE the first React paint. App also applies it
// in an effect, but that runs after the first commit — with the hardcoded dark
// CSS fallbacks in index.css that paints one dark frame before the real theme
// lands (a flash for light/custom themes). Applying synchronously here means
// the first painted frame already carries the persisted colors.
applyTheme(initialState.theme);

const root = document.getElementById('root');
if (!root) throw new Error('DROIDEX root element is missing.');

// The menu bar panel's page starts from this script too, so the bundler keeps
// what the two share in the app's one entry chunk instead of splitting it up.
if (document.documentElement.dataset.window === 'menu-bar') {
  void import('./menu-bar/main');
} else {
  // Every Motion animation honours the system's reduced-motion setting: what
  // moves or scales jumps to its end, and fades stay.
  createRoot(root).render(
    <StrictMode>
      <MotionConfig reducedMotion="user">
        <StoreProvider>
          <VoiceProvider>
            <App />
          </VoiceProvider>
          <HoverTips />
        </StoreProvider>
      </MotionConfig>
    </StrictMode>,
  );
}

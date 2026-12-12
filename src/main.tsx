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
import App from './App';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-600.css';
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
// The visible-viewport tracker only does work in the phone layout, so App
// loads its chunk with the other phone chunks instead of the desktop entry.
// `--app-height` falls back to 100dvh until it lands (index.css), the same
// size it would set then.

const root = document.getElementById('root');
if (!root) throw new Error('DROIDEX root element is missing.');

// Every Motion animation honours the system's reduced-motion setting: what
// moves or scales jumps to its end, and fades stay.
createRoot(root).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <StoreProvider>
        <VoiceProvider>
          <App />
        </VoiceProvider>
      </StoreProvider>
    </MotionConfig>
  </StrictMode>,
);

// Anonymous installation counting, loaded after the first render so neither the
// module nor the Datadog SDK sits in the initial bundle. It no-ops outside
// packaged builds; after consent is confirmed the SDK itself waits for paint
// and idle before loading.
if (window.droidex) {
  void import('./lib/usageAnalytics').then((module) => module.startUsageAnalytics());
}

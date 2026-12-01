import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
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

const OPTIONAL_DISPLAY_FONTS_URL =
  'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Silkscreen:wght@400&display=swap';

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

createRoot(root).render(
  <StrictMode>
    <StoreProvider>
      <VoiceProvider>
        <App />
      </VoiceProvider>
    </StoreProvider>
  </StrictMode>,
);

// Inter and Silkscreen are personality fonts, not first-paint requirements:
// JetBrains Mono is bundled locally above, and these arrive only after load.
window.addEventListener(
  'load',
  () => {
    window.setTimeout(() => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = OPTIONAL_DISPLAY_FONTS_URL;
      document.head.append(link);
    }, 0);
  },
  { once: true },
);

// Anonymous installation counting, loaded after the first render so neither the
// module nor the Datadog SDK sits in the initial bundle. It no-ops outside
// packaged builds, and the SDK is only fetched once the main process confirms
// reporting is configured and consented to.
if (window.droidex) {
  void import('./lib/usageAnalytics').then((module) => module.startUsageAnalytics());
}

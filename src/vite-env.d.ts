/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Turns the bot characters gallery on in a review build. */
  readonly VITE_BOT_GALLERY?: string;
}

interface Window {
  __droidexPerf?: {
    getSnapshot: () => import('./lib/rendererPerf').RendererPerfSnapshot;
  };
}

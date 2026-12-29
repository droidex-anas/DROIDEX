import { createIcon } from './Icon.js';

const MIC_CRADLE = <path d="M5 10v.5a7 7 0 0 0 14 0V10M12 17.5v3" />;

export const Mic = createIcon(
  'mic',
  <>
    <rect x="9" y="3.25" width="6" height="10.5" rx="3" />
    {MIC_CRADLE}
  </>,
);

export const MicFilled = createIcon(
  'mic-filled',
  <>
    <rect x="9" y="3.25" width="6" height="10.5" rx="3" fill="currentColor" />
    {MIC_CRADLE}
  </>,
);

export const VoiceWave = createIcon('voice-wave', <path d="M4.5 9.5v5m5-10v15m5-13v11m5-8v5" />);

// The filled form is the round voice-mode button: a disc with the bars cut out.
export const VoiceWaveFilled = createIcon(
  'voice-wave-filled',
  <path
    fill="currentColor"
    stroke="none"
    fillRule="evenodd"
    d="M12 2.75a9.25 9.25 0 1 1 0 18.5 9.25 9.25 0 0 1 0-18.5ZM7.15 10.7a.6.6 0 0 1 1.2 0v2.6a.6.6 0 0 1-1.2 0Zm2.75-2.35a.6.6 0 0 1 1.2 0v7.3a.6.6 0 0 1-1.2 0Zm2.75 1.25a.6.6 0 0 1 1.2 0v4.8a.6.6 0 0 1-1.2 0Zm2.75 1.5a.6.6 0 0 1 1.2 0v1.8a.6.6 0 0 1-1.2 0Z"
  />,
);

// The muted microphone: the capsule and cradle break where the slash crosses.
export const MicOff = createIcon(
  'mic-off',
  <path d="M15 10V6.25a3 3 0 0 0-5.5-1.65M9 9v1.75a3 3 0 0 0 4.5 2.6M5 10v.5a7 7 0 0 0 11 5.75M19 10v.5q0 1.5-.6 2.75M12 17.5v3M4 4l16 16" />,
);

const SPEAKER = (
  <path d="M6.5 7.5 9.6 5q1.9-1.4 1.9 1v12q0 2.4-1.9 1l-3.1-2.5H5q-2 0-2-2v-5q0-2 2-2Z" />
);

export const Volume = createIcon(
  'volume',
  <>
    {SPEAKER}
    <path d="M15 9a4.2 4.2 0 0 1 0 6m3-9a8.5 8.5 0 0 1 0 12" />
  </>,
);

export const VolumeOff = createIcon(
  'volume-off',
  <>
    {SPEAKER}
    <path d="m15.5 9.5 5 5m0-5-5 5" />
  </>,
);

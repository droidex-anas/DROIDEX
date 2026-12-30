import {
  Maximize,
  Pause,
  Play,
  Video,
  Volume,
  VolumeOff,
  type IconComponent,
} from '@droidex/icons';
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { pathBaseName, videoSrc } from '../../lib/localImage';
import { setRecent } from '../../lib/recentValues';
import { useProseWorkspaceRoot } from '../transcript/ProseFileLink';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';
import './transcriptVideo.css';

// The transcript unmounts rows out of sight, so a video that was on screen comes
// back in a box of its own shape instead of moving the text under the reader.
const videoRatios = new Map<string, number>();
const USUAL_RATIO = 16 / 9;
// A clip taller than this stands in the middle of a box this shape.
const TALLEST_RATIO = 4 / 3;

declare global {
  interface HTMLVideoElement {
    /** Chromium's only sign that a video has sound. */
    readonly webkitAudioDecodedByteCount?: number;
  }
}

/**
 * A video inside a message body, played where it stands. The controls sit under
 * the picture: agents mostly show screen recordings, whose bottom edge matters.
 */
export function TranscriptVideo({ reference, label }: { reference: string; label?: string }) {
  const src = videoSrc(reference, useProseWorkspaceRoot());
  const caption = label?.trim() ?? '';
  const name = caption || pathBaseName(reference);
  // Keyed by src, so another video in the same place gets a fresh try.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (src === null || failedSrc === src) {
    return (
      <span
        title={reference}
        className="my-1 flex w-fit max-w-full items-center gap-2 rounded-md bg-elevated/50 px-2 py-1 text-label text-muted"
      >
        <Video className="size-icon-md shrink-0" />
        <span className="truncate">Can’t play “{name}”</span>
      </span>
    );
  }
  return (
    <span className="my-4 block">
      <Player
        key={src}
        src={src}
        name={name}
        onFail={() => {
          setFailedSrc(src);
        }}
      />
      {caption && <span className="mt-2 block text-body text-muted">{caption}</span>}
    </span>
  );
}

function Player({ src, name, onFail }: { src: string; name: string; onFail: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [ratio, setRatio] = useState(videoRatios.get(src) ?? USUAL_RATIO);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [hasSound, setHasSound] = useState(false);

  // Not a prop: React would start the load before the player is on the page, and
  // drop what the video says of itself until then.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.src = src;
    return () => {
      // Chromium keeps loading a video that has left the page.
      video.removeAttribute('src');
      video.load();
    };
  }, [src]);

  const toggle = () => {
    const video = videoRef.current;
    if (!video) return;
    // A play cut short by a pause rejects; a video that cannot play reports its own error.
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  };

  // Known once preloading rests, a little after the first picture.
  const hearSound = () => {
    setHasSound(videoRef.current?.webkitAudioDecodedByteCount !== 0);
  };

  return (
    <span
      role="group"
      aria-label={`Video: ${name}`}
      className="block select-none rounded-lg bg-surface p-1"
    >
      <video
        ref={videoRef}
        aria-label={name}
        preload="metadata"
        playsInline
        muted={muted}
        className="block w-full cursor-pointer rounded-md object-contain"
        style={{ aspectRatio: Math.max(ratio, TALLEST_RATIO) }}
        onClick={toggle}
        onPlay={() => {
          setPlaying(true);
        }}
        onPause={() => {
          setPlaying(false);
        }}
        onVolumeChange={({ currentTarget }) => {
          setMuted(currentTarget.muted);
        }}
        onDurationChange={({ currentTarget }) => {
          setDuration(currentTarget.duration);
        }}
        onLoadedMetadata={({ currentTarget: { videoWidth, videoHeight } }) => {
          if (videoWidth === 0 || videoHeight === 0) return;
          setRecent(videoRatios, src, videoWidth / videoHeight);
          setRatio(videoWidth / videoHeight);
        }}
        onSuspend={hearSound}
        onTimeUpdate={hearSound}
        onError={onFail}
      />
      <span className="mt-1 flex items-center gap-1">
        <Control
          label={playing ? 'Pause' : 'Play'}
          icon={playing ? Pause : Play}
          onClick={toggle}
        />
        <Timeline videoRef={videoRef} playing={playing} duration={duration} />
        {hasSound && (
          <Control
            label={muted ? 'Unmute' : 'Mute'}
            icon={muted ? VolumeOff : Volume}
            onClick={() => {
              setMuted(!muted);
            }}
          />
        )}
        <Control
          label="Full screen"
          icon={Maximize}
          onClick={() => void videoRef.current?.requestFullscreen()}
        />
      </span>
    </span>
  );
}

function Control({
  label,
  icon,
  onClick,
}: {
  label: string;
  icon: IconComponent;
  onClick: () => void;
}) {
  const Icon = icon;
  return (
    <Tooltip label={label}>
      <Button
        variant="ghost"
        size="sm"
        aria-label={label}
        icon={<Icon className={`size-icon-md ${Icon === Play ? 'fill-current' : ''}`} />}
        onClick={onClick}
      />
    </Tooltip>
  );
}

/** The time and the track, which alone redraw on every frame while the video plays. */
function Timeline({
  videoRef,
  playing,
  duration,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  playing: boolean;
  duration: number;
}) {
  const [time, setTime] = useState(0);
  // A recording still being written has no end to seek towards.
  const length = Number.isFinite(duration) ? duration : 0;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const read = () => {
      setTime(video.currentTime);
    };
    // Seeks made in full screen too.
    video.addEventListener('timeupdate', read);
    let frame = 0;
    const follow = () => {
      read();
      frame = requestAnimationFrame(follow);
    };
    if (playing) follow();
    return () => {
      video.removeEventListener('timeupdate', read);
      cancelAnimationFrame(frame);
    };
  }, [playing, videoRef]);

  const clock = `${clockTime(time)} / ${clockTime(length)}`;
  return (
    <>
      <input
        type="range"
        min={0}
        max={length}
        step="any"
        value={Math.min(time, length)}
        disabled={length === 0}
        aria-label="Position"
        aria-valuetext={clock}
        className="video-timeline h-control-sm min-w-0 flex-1"
        style={{ '--played': length === 0 ? 0 : time / length } as CSSProperties}
        onChange={(event) => {
          const next = Number(event.target.value);
          setTime(next);
          if (videoRef.current) videoRef.current.currentTime = next;
        }}
      />
      <span className="whitespace-nowrap px-2 text-caption tabular-nums text-muted">{clock}</span>
    </>
  );
}

function clockTime(seconds: number): string {
  const whole = Math.floor(seconds);
  return `${String(Math.floor(whole / 60))}:${String(whole % 60).padStart(2, '0')}`;
}

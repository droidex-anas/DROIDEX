import type { CSSProperties } from 'react';
import type { SimulatorNote, SimulatorState } from '@droidex/protocol';
import { X } from '@droidex/icons';
import { PROVIDER_LABELS } from '../../features/providers/providerIdentity';
import { simulatorApi } from '../../lib/simulator';
import { useStoreSelector } from '../../hooks/useStore';
import { designMarkColor } from '../browser/designMarks';
import { Button } from '../ui/Button';

const percent = (part: number, whole: number) => `${String((part / whole) * 100)}%`;

/** What the agent points at on the screen, each with its words beside it. */
export function AgentNotes({
  state: { appSessionId, phase, screen, notes = [] },
  onAnswer,
}: {
  state: SimulatorState;
  onAnswer?: (note: SimulatorNote) => void;
}) {
  const provider = useStoreSelector(({ sessions }) =>
    Object.hasOwn(sessions, appSessionId) ? sessions[appSessionId].provider : undefined,
  );
  if (!screen || phase !== 'live') return null;
  const agent = provider ? PROVIDER_LABELS[provider] : 'Agent';
  return notes.map((note) => (
    <div
      key={note.id}
      className="pointer-events-none absolute inset-0 hover:z-10 focus-within:z-10"
    >
      <div
        aria-hidden="true"
        className="absolute rounded-md"
        style={{
          // Seen on a light and on a dark app, as the user's own marks are.
          outline: `2px dashed ${designMarkColor()}`,
          left: percent(note.box.x, screen.width),
          top: percent(note.box.y, screen.height),
          width: percent(note.box.width, screen.width),
          height: percent(note.box.height, screen.height),
        }}
      />
      <div
        role="note"
        className="pointer-events-auto absolute flex w-max items-start gap-1 rounded-md bg-raised p-1 shadow-lg"
        style={besideBox(note.box, screen)}
      >
        <button
          type="button"
          disabled={!onAnswer}
          onClick={() => onAnswer?.(note)}
          className="min-w-0 rounded-md px-1.5 py-1 text-left enabled:hover:bg-raised-hover"
        >
          <span className="block text-caption text-muted">{agent}</span>
          <span className="block break-words text-label text-primary">{note.text}</span>
        </button>
        <Button
          variant="ghost"
          size="sm"
          icon={X}
          aria-label={`Dismiss note: ${note.text}`}
          onClick={() => void simulatorApi()?.dismissNote(appSessionId, note.id)}
        />
      </div>
    </div>
  ));
}

/** On the roomier side of the box, and within the screen even when the box fills it. */
function besideBox(
  box: SimulatorNote['box'],
  screen: { width: number; height: number },
): CSSProperties {
  const right = screen.width - box.x - box.width;
  const below = screen.height - box.y - box.height;
  const inset = (part: number, whole: number, most: string) =>
    `clamp(0.5rem, calc(${percent(part, whole)} + 0.5rem), ${most})`;
  const across = inset(Math.min(box.x, right), screen.width, '40%');
  return {
    maxWidth: `calc(100% - ${across} - 0.5rem)`,
    ...(box.x <= right ? { left: across } : { right: across }),
    ...(below >= box.y
      ? { top: inset(box.y + box.height, screen.height, '70%') }
      : { bottom: inset(screen.height - box.y, screen.height, '70%') }),
  };
}

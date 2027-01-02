import { motion } from 'framer-motion';
import type { PcKind } from '@droidex/protocol/wire';
import { cn } from '../../components/ui/cn';
import { TRANSITION } from '../../lib/motion';
import { thisComputer } from '../../lib/thisComputer';
import { capitalise } from '../projects/projectNames';

/** A monitor with a small DROIDEX on it, or a server with no screen: the shapes of the rows' icons. */
export function Machine({ kind, dim = false }: { kind: PcKind; dim?: boolean }) {
  return (
    <svg
      viewBox="0 0 112 80"
      aria-hidden="true"
      className={cn('h-20 w-28 shrink-0', dim && 'opacity-40')}
    >
      {kind === 'computer' ? (
        <>
          <path d="M49 66h14v9H49z" className="fill-active" />
          <rect x="38" y="74" width="36" height="4" rx="2" className="fill-active" />
          <rect x="4" y="2" width="104" height="66" rx="8" className="fill-active" />
          <rect x="8" y="6" width="96" height="58" rx="4.5" className="fill-bg" />
          <path
            d="M8 10.5A4.5 4.5 0 0 1 12.5 6H32v58H12.5A4.5 4.5 0 0 1 8 59.5Z"
            className="fill-surface"
          />
          <g className="fill-text" opacity="0.28">
            <rect x="13" y="13" width="13" height="3" rx="1.5" />
            <rect x="13" y="21" width="10" height="3" rx="1.5" />
            <rect x="13" y="29" width="12" height="3" rx="1.5" />
            <rect x="38" y="25" width="42" height="3" rx="1.5" />
            <rect x="38" y="32" width="50" height="3" rx="1.5" />
            <rect x="38" y="39" width="30" height="3" rx="1.5" />
          </g>
          <rect x="68" y="11" width="31" height="8" rx="4" className="fill-active" />
          <rect x="38" y="50" width="61" height="9" rx="4.5" className="fill-elevated" />
          <circle cx="94" cy="54.5" r="2.5" className="fill-text" />
        </>
      ) : (
        [8, 42].map((y) => (
          <g key={y}>
            <rect x="12" y={y} width="88" height="30" rx="8" className="fill-active" />
            <circle cx="25" cy={y + 15} r="3.5" className="fill-text" opacity="0.72" />
            <g className="fill-text" opacity="0.28">
              <rect x="58" y={y + 13.5} width="30" height="3" rx="1.5" />
              <rect x="44" y={y + 13.5} width="8" height="3" rx="1.5" />
            </g>
          </g>
        ))
      )}
    </svg>
  );
}

const LABEL = {
  waiting: (here: string, there: string) => `${here} waits for ${there}`,
  asking: (here: string, there: string) => `${there} asks to be linked with ${here}`,
  linked: (here: string, there: string) => `${here} and ${there} are linked`,
};

/** Two PCs and the line between them, on every step of linking. */
export function PcPicture({
  here,
  there,
  kind,
  stage,
}: {
  here: string;
  there: string;
  kind: PcKind;
  /** The other PC is faint until it is heard from, and the line closes once the two are linked. */
  stage: keyof typeof LABEL;
}) {
  return (
    <div
      role="img"
      aria-label={LABEL[stage](here, there)}
      className="flex select-none rounded-lg bg-bg px-4 pb-4 pt-6"
    >
      <NamedMachine name={here} kind="computer" />
      <div className="-mx-8 flex h-20 w-32 shrink-0 items-center justify-center gap-3">
        {stage === 'linked' ? (
          <motion.span
            initial={{ scaleX: 0 }}
            animate={{ scaleX: 1 }}
            transition={TRANSITION.move}
            className="h-0.5 w-full origin-left rounded-full bg-text"
          />
        ) : (
          [0, 1, 2, 3, 4].map((dot) => (
            <span
              key={dot}
              style={{ animationDelay: `${String(dot * 180)}ms` }}
              className="size-1 animate-pulse rounded-full bg-text motion-reduce:animate-none"
            />
          ))
        )}
      </div>
      <NamedMachine name={there} kind={kind} dim={stage === 'waiting'} />
    </div>
  );
}

function NamedMachine({ name, kind, dim }: { name: string; kind: PcKind; dim?: boolean }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center gap-3">
      <Machine kind={kind} dim={dim} />
      <span className="max-w-full truncate text-caption text-secondary" title={name}>
        {name}
      </span>
    </div>
  );
}

/** What linking a PC is for, before there is one. */
export function AskedHereRunThere() {
  return (
    <div
      role="img"
      aria-label={`A chat on ${thisComputer()} asks for the tests, and another PC runs them`}
      className="flex select-none items-center gap-3 text-left phone:flex-col"
    >
      <figure className="w-56">
        <div className="flex h-28 flex-col justify-between rounded-lg bg-surface p-3 shadow-sm">
          <p className="ml-auto w-fit rounded-lg bg-prompt-bubble px-3 py-1.5 text-caption text-primary">
            Run the tests on build-box
          </p>
          <p className="text-caption text-primary">All 248 tests pass.</p>
        </div>
        <figcaption className="mt-2 text-center text-caption text-muted">
          {capitalise(thisComputer())}
        </figcaption>
      </figure>
      <span aria-hidden="true" className="mb-6 h-0.5 w-8 rounded-full bg-active phone:hidden" />
      <figure className="w-56">
        <div className="h-28 rounded-lg bg-surface p-3 font-mono text-code-sm text-muted shadow-sm">
          <p className="text-primary">$ npm test</p>
          <p className="mt-1.5">api 96 passed</p>
          <p>web 152 passed</p>
          <p className="mt-1.5 text-secondary">Done in 41 s</p>
        </div>
        <figcaption className="mt-2 text-center text-caption text-muted">build-box</figcaption>
      </figure>
    </div>
  );
}

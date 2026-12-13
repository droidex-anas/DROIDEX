import { Bell, Chat, CircleAlert, Hierarchy, Plus, Project } from '@droidex/icons';
import { useReducedMotion } from 'framer-motion';
import { ActivityStatusGlyph } from '../../components/ActivityStatusGlyph';
import { ModelIcon, type Provider } from '../../components/ModelIcon';
import { StarterTiles } from '../../components/StarterTile';
import { Button } from '../../components/ui/Button';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { EmptyState } from '../../components/ui/EmptyState';
import { PROJECT_STARTERS } from './projectStarters';
import { SectionHeader } from '../../components/ui/SectionHeader';

const STEPS = [
  {
    icon: Chat,
    title: 'You give it a goal',
    body: 'Say what done looks like, the way you would brief a teammate.',
  },
  {
    icon: Hierarchy,
    title: 'It splits the work',
    body: 'Parts that can run at once go to their own agents, on any harness.',
  },
  {
    icon: Bell,
    title: 'It checks in with you',
    body: 'Questions and finished parts come back to this one chat.',
  },
] as const;

/* Three states, never mixed: the runtime could not answer, it has not answered
   yet, or it answered with nothing. A failure that read as "still loading" left
   the tab spinning with no way to learn why. Nothing rises in: the page is
   reached by switching tabs too, and it should not replay each time. */
export function ProjectsEmpty({
  loading,
  error,
  offerStart,
  onStart,
}: {
  loading: boolean;
  error: string;
  // Left out where the page header already offers New project.
  offerStart: boolean;
  onStart: (prompt?: string) => void;
}) {
  const { phone } = useViewportLayout();
  if (error) {
    return (
      <EmptyState icon={CircleAlert} title="Projects could not be loaded" description={error} />
    );
  }
  if (loading) {
    return <p className="py-10 text-center text-body text-muted">Loading projects…</p>;
  }
  return (
    <>
      {/* The diagram is drawn for 440px and clips on a phone; the icon takes its place. */}
      <EmptyState
        {...(phone ? { icon: Project } : { illustration: <ProjectCrew /> })}
        title="One chat, one goal"
        description="A project is a chat that leads the work. Give it a goal once, and it writes the plan, hands out the parts and keeps you posted until it is done."
      >
        {offerStart && (
          <Button
            variant="primary"
            icon={Plus}
            onClick={() => {
              onStart();
            }}
          >
            Start a project
          </Button>
        )}
      </EmptyState>
      <ul className="mt-2 grid grid-cols-3 gap-6 text-center phone:grid-cols-1 phone:gap-4 phone:text-left">
        {STEPS.map((step) => (
          <li
            key={step.title}
            className="flex flex-col items-center phone:flex-row phone:items-start phone:gap-3"
          >
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-surface text-secondary">
              <step.icon className="size-icon-md" />
            </span>
            <span className="flex flex-col items-center phone:items-start">
              <span className="mt-3 text-body-strong text-primary phone:mt-0">{step.title}</span>
              <span className="mt-1 max-w-56 text-pretty text-body text-muted phone:max-w-none">
                {step.body}
              </span>
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-10">
        <SectionHeader title="Or start from one of these" />
        <StarterTiles starters={PROJECT_STARTERS} onPick={onStart} onPreview={noPreview} />
      </div>
    </>
  );
}

// No composer here to preview a goal in; picking one opens the project's.
function noPreview(): void {
  // Intentionally empty.
}

const THREADS: readonly {
  name: string;
  harness: Provider;
  status: 'settled' | 'working' | 'input';
  x: number;
}[] = [
  { name: 'Theme tokens', harness: 'factory', status: 'settled', x: 0 },
  { name: 'Settings', harness: 'claude', status: 'working', x: 148 },
  { name: 'Screenshots', harness: 'openai', status: 'input', x: 296 },
];

const BOX = { width: 440, height: 196 };
const VIEW_BOX = '0 0 440 196';
const GOAL_LINK = 'M220 32 V80';
// From under the lead to each thread chip's top centre.
// Reports leave each thread at its own moment, so the three never move in step.
// Negative offsets start each mid-route: a dot still waiting to begin sits at
// the drawing's corner.
const REPORT_DELAYS = ['0s', '-0.9s', '-1.7s'];
const THREAD_LINKS = [
  'M220 120 C220 148, 72 128, 72 160',
  'M220 120 V160',
  'M220 120 C220 148, 368 128, 368 160',
];

/* A project in miniature, in the app's own marks: the goal, the chat that
   leads it, and threads on three harnesses, with reports travelling back up. */
function ProjectCrew() {
  const reduceMotion = useReducedMotion();
  return (
    <div aria-hidden className="relative" style={BOX}>
      <svg viewBox={VIEW_BOX} className="absolute inset-0 size-full text-text/15" fill="none">
        <path d={GOAL_LINK} stroke="currentColor" strokeWidth="1.5" />
        {THREAD_LINKS.map((path, index) => {
          return (
            <g key={path}>
              <path d={path} stroke="currentColor" strokeWidth="1.5" />
              {!reduceMotion && (
                <circle r="2.5" className="fill-accent">
                  <animateMotion
                    dur="2.8s"
                    begin={REPORT_DELAYS[index]}
                    repeatCount="indefinite"
                    keyPoints="1;0"
                    keyTimes="0;1"
                    calcMode="linear"
                    path={path}
                  />
                </circle>
              )}
            </g>
          );
        })}
      </svg>

      <span className="absolute inset-x-0 top-0 mx-auto flex h-control-md w-fit items-center gap-1.5 rounded-full bg-raised pl-2.5 pr-3.5 shadow-sm">
        <Project className="size-icon-sm text-accent" />
        <span className="whitespace-nowrap text-label text-primary">Ship dark mode</span>
      </span>

      <span className="absolute inset-x-0 top-20 mx-auto flex w-56 items-center gap-2.5 rounded-2xl bg-raised px-3 py-2.5 shadow-md">
        <ModelIcon provider="factory" size={20} />
        <span className="flex min-w-0 flex-1 flex-col gap-1.5 text-left">
          <span className="text-label text-primary">Lead</span>
          <span className="h-1.5 w-28 rounded-full bg-text/10" />
        </span>
        <ActivityStatusGlyph status="working" decorative />
      </span>

      {THREADS.map((thread) => (
        <span
          key={thread.name}
          style={{ left: thread.x }}
          className="absolute top-40 flex h-control-md w-36 items-center gap-1.5 rounded-full bg-raised pl-2 pr-2.5 shadow-sm"
        >
          <ModelIcon provider={thread.harness} size={16} />
          <span className="min-w-0 flex-1 truncate text-left text-label text-secondary">
            {thread.name}
          </span>
          <ActivityStatusGlyph status={thread.status} decorative />
        </span>
      ))}
    </div>
  );
}

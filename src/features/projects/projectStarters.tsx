import { SKETCH_INK as INK, SKETCH_MARK as MARK, type Starter } from '../../components/StarterTile';

/* Goals a project is good at: work with parts that can run at once. Each seeds
   the start of the goal (it never sends), so the user only adds the specifics. */
export const PROJECT_STARTERS: readonly Starter[] = [
  {
    label: 'Ship a feature',
    hint: 'built and tested end to end',
    prompt: 'Ship this feature end to end, with tests: ',
    sketch: (
      <span className="flex w-24 flex-col gap-1.5">
        <span className={`h-1.5 w-16 rounded-full ${INK}`} />
        {['w-10', 'w-14', 'w-8'].map((width, index) => (
          <span key={width} className="flex items-center gap-1.5 pl-3">
            <span className={`size-2 shrink-0 rounded-full ${index === 1 ? MARK : INK}`} />
            <span className={`h-1.5 rounded-full ${width} ${index === 1 ? MARK : INK}`} />
          </span>
        ))}
      </span>
    ),
  },
  {
    label: 'Clear the bug list',
    hint: 'one thread for each bug',
    prompt: 'Fix each of these bugs in its own thread, then tell me what changed: ',
    sketch: (
      <span className="flex gap-1.5">
        {[INK, MARK, INK].map((tone, index) => (
          <span key={index} className="flex w-7 flex-col gap-1 rounded-md bg-text/5 p-1">
            <span className={`size-2 rounded-full ${tone}`} />
            <span className={`h-1 w-4 rounded-full ${INK}`} />
            <span className={`h-1 w-3 rounded-full ${INK}`} />
          </span>
        ))}
      </span>
    ),
  },
  {
    label: 'Upgrade',
    hint: 'a dependency and what breaks',
    prompt: 'Upgrade this dependency and fix everything it breaks: ',
    sketch: (
      <span className="flex items-end gap-2">
        <span className={`h-6 w-7 rounded-md ${INK}`} />
        <span className={`h-1.5 w-4 self-center rounded-full ${INK}`} />
        <span className={`h-10 w-9 rounded-md ${MARK}`} />
      </span>
    ),
  },
  {
    label: 'Raise coverage',
    hint: 'tests for the risky parts',
    prompt: 'Find the riskiest untested code and add tests for it: ',
    sketch: (
      <span className="flex h-10 items-end gap-1.5">
        {['h-3', 'h-5', 'h-4', 'h-7', 'h-10'].map((height, index) => (
          <span key={height} className={`w-3 rounded-xs ${height} ${index === 4 ? MARK : INK}`} />
        ))}
      </span>
    ),
  },
];

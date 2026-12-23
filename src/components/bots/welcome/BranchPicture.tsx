import { motion } from 'framer-motion';
import { EASE_SMOOTH_OUT, prefersReducedMotion } from '../../../lib/motion';
import { BRANCH_Y, TILE, branchX } from './crewSpots';

const NAMES = ['fix-login', 'dark-mode', 'faster-ci', 'empty-states', 'upload-bug', 'api-docs'];
/** How far left of its agent a branch leaves `main`. */
const LEAVES = 60;
/** Commits every branch apart, far enough out for the widest window. */
const COMMITS = 14;

/**
 * `main` runs right across the window under the bot's feet, your commits on
 * it. With a project to work in, a branch of its own grows out to each agent;
 * the agents themselves are the Crew's.
 */
export function BranchPicture({ count, feet }: { count: number; feet: number }) {
  const still = prefersReducedMotion();
  const middle = Math.floor(COMMITS / 2);
  return (
    <div
      role="img"
      aria-label={
        count > 0
          ? 'Every agent on a branch of its own. main is untouched.'
          : 'main, with nothing branching off it.'
      }
      className="bot-welcome-branches"
      style={{ top: -feet }}
    >
      <motion.div
        initial={still ? false : { scaleX: 0 }}
        animate={{ scaleX: 1 }}
        transition={{ duration: 0.6, ease: EASE_SMOOTH_OUT }}
        className="bot-welcome-main"
      />
      <span className="bot-welcome-main-name text-body-strong text-primary">main</span>
      <svg fill="none" strokeWidth={2} strokeLinecap="round" className="overflow-visible">
        {Array.from({ length: COMMITS }, (_, index) => (
          <circle
            key={index}
            cx={branchX(index - middle, count) - LEAVES}
            r={4.5}
            className="fill-text"
          />
        ))}
        {NAMES.map((name, index) => {
          const end = branchX(index, count);
          const start = end - LEAVES;
          const depth = feet + BRANCH_Y;
          const grown = index < count;
          return (
            <motion.path
              key={name}
              d={`M${String(start)} 0C${String(start)} ${String(depth * 0.75)} ${String(start + 8)} ${String(depth)} ${String(start + 32)} ${String(depth)}H${String(end - TILE / 4 - 6)}`}
              className="stroke-muted"
              initial={{ pathLength: 0, opacity: 0 }}
              animate={{ pathLength: grown ? 1 : 0, opacity: grown ? 1 : 0 }}
              transition={{
                duration: still ? 0 : 0.5,
                ease: EASE_SMOOTH_OUT,
                delay: grown && !still ? 0.3 + index * 0.08 : 0,
              }}
            />
          );
        })}
      </svg>
      {NAMES.slice(0, count).map((name, index) => (
        <motion.span
          key={name}
          className="bot-welcome-branch-name text-body text-secondary"
          style={{
            left: `calc(50% + ${String(branchX(index, count))}px)`,
            top: feet + BRANCH_Y + 24,
          }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: { delay: still ? 0 : 0.55 + index * 0.08 } }}
        >
          {name}
        </motion.span>
      ))}
    </div>
  );
}

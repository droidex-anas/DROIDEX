import { AnimatePresence, motion } from 'framer-motion';
import { Globe, MousePointer } from '@droidex/icons';
import { Approval } from '../../components/Approval';
import { ChoiceRow } from '../../components/ui/Choice';
import { cn } from '../../components/ui/cn';
import { Film } from '../../components/ui/Film';
import { EASE_SMOOTH_OUT, SPRING, TRANSITION } from '../../lib/motion';

type Beat = 'stopped' | 'ask' | 'reach' | 'pick' | 'inside';

const BEATS = [
  ['stopped', 1_500],
  ['ask', 2_600],
  ['reach', 700],
  ['pick', 700],
  ['inside', 4_200],
] as const;

const SHEET = { width: 440, height: 272 };
const SITE = 'northwind.example';
const INVOICES = [
  ['December', '1,240.00'],
  ['November', '1,180.00'],
  ['October', '1,215.00'],
];
const TRAVEL = { duration: 0.7, ease: EASE_SMOOTH_OUT };
const FADES = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { ...TRANSITION.move, delay: 0.25 } },
  exit: { opacity: 0, transition: TRANSITION.quick },
};

/** An agent stopped at a sign-in page, the card it asks with, and the page after it. */
export function SignInsFilm() {
  return (
    <Film<Beat> beats={BEATS} still="ask">
      {(beat) => <Scene beat={beat} />}
    </Film>
  );
}

function Scene({ beat }: { beat: Beat }) {
  const isInside = beat === 'inside';
  const isAsking = beat === 'ask' || beat === 'reach' || beat === 'pick';
  return (
    <div className="flex h-full items-center justify-center">
      <div className="relative" style={SHEET}>
        <div className="absolute inset-0 overflow-hidden rounded-lg bg-bg shadow-lg">
          <div className="flex items-center gap-2 px-4 py-3 text-caption text-muted">
            <Globe className="size-icon-sm" />
            {SITE}
          </div>
          <AnimatePresence initial={false}>
            {isInside ? (
              <motion.div key="inside" {...FADES} className="absolute inset-x-0 top-10 px-6 pt-4">
                <Invoices />
              </motion.div>
            ) : (
              <motion.div key="sign-in" {...FADES} className="absolute inset-x-0 top-10 pt-5">
                <SignInPage />
              </motion.div>
            )}
          </AnimatePresence>
          <AnimatePresence>
            {isAsking && (
              <motion.div
                key="card"
                initial={{ opacity: 0, y: 64 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 24, transition: TRANSITION.quick }}
                transition={SPRING.panel}
                className="absolute inset-x-3 bottom-3 rounded-lg bg-surface shadow-lg"
              >
                <Approval asks="Droid needs to sign in to" secret={SITE}>
                  <div className="-mx-2 flex flex-col">
                    <ChoiceRow label="Use my saved login" description="Only this time." />
                    <ChoiceRow
                      label="Import my sign-in from Chrome"
                      description="No password needed."
                      className={cn(beat === 'pick' && 'before:bg-raised-hover')}
                    />
                  </div>
                </Approval>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        <AnimatePresence>
          {(beat === 'reach' || beat === 'pick') && (
            <motion.div
              key="pointer"
              initial={{ opacity: 0, x: 400, y: 300 }}
              animate={{ opacity: 1, x: 250, y: 226 }}
              exit={{ opacity: 0 }}
              transition={TRAVEL}
              className="absolute left-0 top-0 text-primary"
            >
              <MousePointer className="size-icon-md fill-current drop-shadow-md" />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

function SignInPage() {
  return (
    <div className="mx-auto flex w-52 flex-col gap-2">
      <p className="pb-1 text-center text-prose font-semibold text-primary">Sign in</p>
      {['Email', 'Password'].map((label) => (
        <div
          key={label}
          className="flex h-control-md items-center rounded-md bg-field px-3 text-body text-muted"
        >
          {label}
        </div>
      ))}
    </div>
  );
}

function Invoices() {
  return (
    <>
      <p className="pb-3 text-prose font-semibold text-primary">Invoices</p>
      {INVOICES.map(([month, amount], index) => (
        <motion.div
          key={month}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ ...TRANSITION.move, delay: 0.4 + index * 0.08 }}
          className="flex h-control-md items-center justify-between text-body"
        >
          <span className="text-secondary">{month}</span>
          <span className="tabular-nums text-primary">{amount}</span>
        </motion.div>
      ))}
      <motion.p
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ ...TRANSITION.move, delay: 0.9 }}
        className="pt-4 text-body"
      >
        <span className="shimmer-text">Droid is reading your invoices</span>
      </motion.p>
    </>
  );
}

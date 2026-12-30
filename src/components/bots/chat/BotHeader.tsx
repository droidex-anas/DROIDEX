import { useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  CirclePause,
  Ellipsis,
  Maximize,
  PanelRight,
  Play,
  RotateCcw,
  Square,
} from '@droidex/icons';
import { bot, useBot } from '../../../features/bot/bot';
import { EASE_SMOOTH_OUT, SPRING, TRANSITION } from '../../../lib/motion';
import { Button } from '../../ui/Button';
import { Dialog, DialogActions, DialogTitle } from '../../ui/Dialog';
import { Menu } from '../../ui/Menu';
import { Tooltip } from '../../ui/Tooltip';
import { BotAvatar } from '../BotAvatar';
import { OpensMark } from '../kit/BotCard';
import { MoodMark } from '../kit/MoodMark';
import { useBotStatus } from '../botStatus';
import { attempt } from './act';
import { BOT_ID, closePanel, showPage, useBotUi } from './botUi';

/** The one face you follow: from the welcome, to the chat, to the panel. */
export const FACE_LAYOUT_ID = 'bot-face';
/** How it travels between them: heavier than a panel, so your eye can go with it. */
export const FACE_FLIGHT = { type: 'spring', stiffness: 190, damping: 25 } as const;
/** Half of the tallest the name pill gets. Motion keeps corners round while it resizes only when it has them as a number. */
const PILL_RADIUS_PX = 16;

/**
 * The chat's window strip, as in every other view: its controls end where
 * DROIDEX's do, and the panel toggle keeps its place when the panel opens
 * under it.
 */
export function BotTopRow({
  covered,
  onOpenApp,
}: {
  covered: boolean;
  onOpenApp: (() => void) | undefined;
}) {
  const { met } = useBotStatus();
  const { panel } = useBotUi();
  return (
    <div
      data-electron-drag-region
      // Under the panel, which has the same corner.
      inert={covered}
      className="window-strip absolute inset-x-0 top-0 z-20 flex items-center justify-end gap-1 pr-2"
    >
      {onOpenApp && (
        <Tooltip label="Open in DROIDEX" placement="bottom">
          <Button
            variant="ghost"
            size="md"
            icon={Maximize}
            aria-label="Open in DROIDEX"
            onClick={onOpenApp}
          />
        </Tooltip>
      )}
      <ChatMenu />
      {met && !panel.open && <PanelToggle open={false} />}
    </div>
  );
}

export function PanelToggle({ open }: { open: boolean }) {
  const label = open ? 'Hide details' : 'Show details';
  return (
    <Tooltip label={label} placement="bottom">
      <Button
        variant="ghost"
        size="md"
        icon={PanelRight}
        aria-label={label}
        aria-pressed={open}
        data-panel-toggle
        onClick={() => {
          if (open) closePanel();
          else showPage({ kind: 'about' });
        }}
      />
    </Tooltip>
  );
}

/**
 * The bot's face over the top of its chat, its name on a pill under it so it
 * reads over whatever scrolls beneath, and a small mark beside the name while
 * it is up to something. Either one opens the panel.
 */
export function BotFace({ talking }: { talking: boolean }) {
  const { name, look, mood } = useBotStatus();
  const { panel, reading } = useBotUi();
  const open = () => {
    showPage({ kind: 'about' });
  };
  // The panel's own face takes over while the panel is about the bot.
  if (panel.open && panel.page.kind === 'about') return null;
  return (
    <motion.div
      // It would peek out over the top of a text you opened to read.
      inert={reading !== null}
      initial={false}
      animate={{ opacity: reading ? 0 : 1 }}
      transition={TRANSITION.move}
      className="bot-face-place pointer-events-none absolute inset-x-0 top-7 z-10 flex justify-center"
    >
      <div className="pointer-events-auto flex flex-col items-center">
        <motion.button
          type="button"
          layoutId={FACE_LAYOUT_ID}
          transition={FACE_FLIGHT}
          aria-label={`About ${name}`}
          onClick={open}
          className="flex rounded-full"
        >
          <BotAvatar
            look={look}
            mood={mood}
            size={44}
            botId={BOT_ID}
            talking={talking}
            badge={false}
            interactive
          />
        </motion.button>
        <motion.button
          type="button"
          layout
          transition={SPRING.press}
          onClick={open}
          style={{ borderRadius: PILL_RADIUS_PX }}
          className="-mt-1 flex h-control-sm max-w-72 items-center gap-2 bg-raised pl-3 pr-2 text-label text-primary shadow-sm transition-colors duration-quick ease-out hover:bg-raised-hover"
        >
          <motion.span layout="position" className="truncate">
            {name}
          </motion.span>
          <AnimatePresence initial={false} mode="popLayout">
            {mood !== 'idle' && (
              <motion.span
                key={mood}
                layout="position"
                initial={{ opacity: 0, scale: 0.5 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.5 }}
                transition={{ duration: 0.18, ease: EASE_SMOOTH_OUT }}
                className="flex"
              >
                <MoodMark mood={mood} />
              </motion.span>
            )}
          </AnimatePresence>
          <motion.span layout="position" className="-ml-1 flex">
            <OpensMark />
          </motion.span>
        </motion.button>
      </div>
    </motion.div>
  );
}

function ChatMenu() {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const paused = useBot((state) => state.snapshot?.paused ?? false);
  const busy = useBot((state) => state.snapshot?.home.busy ?? false);
  const [restarting, setRestarting] = useState(false);
  return (
    <>
      <Tooltip label="Chat options" placement="bottom">
        <Button
          ref={anchor}
          variant="ghost"
          size="md"
          icon={Ellipsis}
          aria-label="Chat options"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => {
            setOpen((shown) => !shown);
          }}
        />
      </Tooltip>
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={anchor}
        label="Chat options"
        placement="bottom-end"
        width={220}
      >
        {busy && (
          <Menu.Item
            icon={Square}
            onSelect={() => {
              void attempt(bot.stopHome());
            }}
          >
            Stop what it’s doing
          </Menu.Item>
        )}
        <Menu.Item
          icon={paused ? Play : CirclePause}
          onSelect={() => {
            void attempt(paused ? bot.resume() : bot.pause());
          }}
        >
          {paused ? 'Resume its work' : 'Pause its work'}
        </Menu.Item>
        <Menu.Item
          icon={RotateCcw}
          onSelect={() => {
            setRestarting(true);
          }}
        >
          Restart…
        </Menu.Item>
      </Menu>
      {restarting && (
        <RestartDialog
          onClose={() => {
            setRestarting(false);
          }}
        />
      )}
    </>
  );
}

function RestartDialog({ onClose }: { onClose: () => void }) {
  const { name } = useBotStatus();
  const restart = useRef<HTMLButtonElement>(null);
  const onRestart = async () => {
    onClose();
    // Opening it again also finds an agent you signed in to since.
    if (await attempt(bot.restart())) bot.open().catch(() => undefined);
  };
  return (
    <Dialog onClose={onClose} initialFocusRef={restart} aria-describedby="bot-restart-description">
      <DialogTitle>Restart {name}?</DialogTitle>
      <p id="bot-restart-description" className="mt-3 text-pretty text-body text-secondary">
        It stops what it is doing and wakes up fresh. This chat, its memory, jobs and reminders all
        stay, and its agents keep working.
      </p>
      <DialogActions>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button ref={restart} variant="primary" onClick={() => void onRestart()}>
          Restart
        </Button>
      </DialogActions>
    </Dialog>
  );
}

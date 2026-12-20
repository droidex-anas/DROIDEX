import { useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { ChevronRight, Ellipsis, PanelRight, RotateCcw, Sun } from '@droidex/icons';
import { SPRING } from '../../../lib/motion';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Menu } from '../../ui/Menu';
import { Tooltip } from '../../ui/Tooltip';
import { BotAvatar } from '../BotAvatar';
import { BOT_ID, loadSampleDay, setPanel, startOver, type BotChatState } from './chatStore';

/** The face the wake screen hands over to the header as the bot gets up. */
export const FACE_LAYOUT_ID = 'bot-face';

/**
 * The bot's face floats over the top of its chat, as in Dots, with its name on
 * a pill under it so it reads over whatever scrolls beneath; either one opens
 * the panel. Preview, the chat's options and the panel toggle sit right.
 */
export function BotHeader({ chat }: { chat: BotChatState }) {
  const awake = chat.facts.stage !== 'asleep';
  const detailsLabel = chat.panel.open ? 'Hide details' : 'Show details';
  const togglePanel = () => {
    setPanel({ open: !chat.panel.open });
  };

  return (
    <header className="pointer-events-none absolute inset-x-0 top-9 z-10 flex justify-center">
      {awake && !chat.panel.open && (
        <div className="pointer-events-auto flex flex-col items-center">
          <motion.button
            type="button"
            layoutId={FACE_LAYOUT_ID}
            transition={SPRING.panel}
            aria-label={`About ${chat.name}`}
            onClick={togglePanel}
            className="rounded-full"
          >
            <BotAvatar
              look={chat.look}
              mood={chat.mood}
              size={40}
              botId={BOT_ID}
              talking={chat.typing}
              interactive
            />
          </motion.button>
          <button
            type="button"
            onClick={togglePanel}
            className="-mt-1 flex h-6 max-w-60 items-center gap-0.5 rounded-full bg-raised pl-2.5 pr-1.5 text-label text-primary shadow-sm transition-colors duration-quick ease-out hover:bg-raised-hover"
          >
            <span className="truncate">{chat.name}</span>
            <ChevronRight className="size-icon-sm shrink-0 text-muted" aria-hidden="true" />
          </button>
        </div>
      )}
      <div className="pointer-events-auto absolute right-4 top-0 flex items-center gap-1">
        <Tooltip label="Scripted for now: the real bot is on its way">
          <span className="mr-1 flex">
            <Badge>Preview</Badge>
          </span>
        </Tooltip>
        <HeaderMenu />
        {awake && (
          <Tooltip label={detailsLabel}>
            <Button
              variant="ghost"
              size="sm"
              icon={PanelRight}
              aria-label={detailsLabel}
              aria-pressed={chat.panel.open}
              data-panel-toggle
              onClick={togglePanel}
            />
          </Tooltip>
        )}
      </div>
    </header>
  );
}

function HeaderMenu() {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip label="Chat options">
        <Button
          ref={anchor}
          variant="ghost"
          size="sm"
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
        <Menu.Item icon={Sun} onSelect={loadSampleDay}>
          Show a sample day
        </Menu.Item>
        <Menu.Divider />
        <Menu.Item icon={RotateCcw} danger onSelect={startOver}>
          Start over
        </Menu.Item>
      </Menu>
    </>
  );
}

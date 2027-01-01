import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { animate, AnimatePresence, motion, useMotionValue, type MotionValue } from 'framer-motion';
import { PanelRight } from '@droidex/icons';
import { teammateOf, type Teammate } from '@droidex/protocol';
import { ScreenPlace } from '../../components/agent-screen/screenPlace';
import { accentStyle } from '../../components/bots/accents';
import { useBotUi } from '../../components/bots/chat/botUi';
import { closePageWindow } from '../../components/bots/chat/pageControl';
import { PageWindow } from '../../components/bots/chat/PageWindow';
import { fitPanel, halfOf, ROWS_PX } from '../../components/bots/chat/panelFit';
import { Button } from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';
import { useScrolling } from '../../components/ui/useScrolling';
import { WindowBar } from '../../components/ui/WindowBar';
import { useWidth } from '../../hooks/useWidth';
import { getLocalStorage } from '../../lib/localStorage';
import { prefersReducedMotion, SPRING } from '../../lib/motion';
import { hasNativeBrowser } from '../../lib/nativeBrowser';
import { forgetBot, isFromBot, useShownTeammate, useShownWork, useTeammates } from './client';
import { Conversation } from './Conversation';
import { CHOICE_TEXT, CHOICE_TITLE, MakeYourOwn, TeammateChoice } from './TeammateChoice';
import { TeammateColumn } from './TeammateColumn';
import { TeammateDialog } from './TeammateDialog';
import { rememberMet } from './teammateNews';
import { WorkView } from './WorkView';

// Shown with the page, over the sidebar, so it loads with it.
export { TeammatesList } from './TeammatesList';

const COLUMN_KEY = 'droid-teammates-column';

/** One teammate at a time, and what it did for other chats. Until there is one, who to add. */
export function TeammatesPage() {
  const loaded = useTeammates((all) => all.loaded);
  const teammate = useShownTeammate();
  const work = useShownWork();
  const root = useRef<HTMLDivElement>(null);
  const room = useWidth(root);
  const [workFromBot] = useState(() => (isFromBot() ? work : undefined));
  useEffect(forgetBot, []);
  const view = work && (
    <WorkView
      key={work.appSessionId}
      work={work}
      fromBot={workFromBot?.appSessionId === work.appSessionId}
    />
  );
  // Its work outlives a teammate the user removed.
  let content: ReactNode;
  if (work && teammateOf(work) !== teammate?.id) content = view;
  else if (teammate)
    content = (
      <Room key={teammate.id} teammate={teammate} workId={work?.appSessionId} room={room}>
        {view}
      </Room>
    );
  else
    content = (
      <div className="flex h-full min-h-0 flex-col" aria-busy={!loaded}>
        <WindowBar />
        {loaded && <FirstChoice />}
      </div>
    );
  return (
    <div ref={root} className="h-full min-h-0">
      {content}
    </div>
  );
}

function FirstChoice() {
  const [making, setMaking] = useState(false);
  useEffect(rememberMet, []);
  const scroll = useRef<HTMLDivElement>(null);
  useScrolling(scroll);
  return (
    <div
      ref={scroll}
      className="cue-enter flex min-h-0 flex-1 flex-col overflow-y-auto px-8 pb-10 pt-3 phone:px-4"
    >
      <div className="m-auto flex w-full max-w-page-wide flex-col gap-6">
        <div className="text-center">
          <h1 className="text-balance text-heading text-primary">{CHOICE_TITLE}</h1>
          <p className="mt-1 text-balance text-body text-muted">{CHOICE_TEXT}</p>
        </div>
        <TeammateChoice />
        <div className="flex justify-center">
          <MakeYourOwn
            onClick={() => {
              setMaking(true);
            }}
          />
        </div>
      </div>
      {making && (
        <TeammateDialog
          onClose={() => {
            setMaking(false);
          }}
        />
      )}
    </div>
  );
}

/** The lasting conversation with a teammate, or one piece of its work, and beside either what is its own. */
function Room({
  teammate,
  workId,
  room,
  children,
}: {
  teammate: Teammate;
  workId: string | undefined;
  room: number;
  /** The piece of work it shows, if one. */
  children: ReactNode;
}) {
  const { name } = teammate;
  const { pageWindow } = useBotUi();
  const [editing, setEditing] = useState(false);
  const [pageOf, setPageOf] = useState<string | null>(null);
  // What the user last did with the column. Until then it is there wherever it fits beside the chat.
  const [chosen, setChosen] = useState(() =>
    getLocalStorage()?.getItem(COLUMN_KEY) === 'closed' ? false : null,
  );
  const { width, overlay } = fitPanel(pageOf ? halfOf(room) : ROWS_PX, room);
  const open = chosen ?? !overlay;
  const close = () => {
    setChosen(false);
  };
  const back = () => {
    setPageOf(null);
  };
  const toggle = () => {
    back();
    setChosen(!open);
    // Where its rows go over the chat it opens for a look, which says nothing about the next visit.
    if (!fitPanel(ROWS_PX, room).overlay)
      getLocalStorage()?.setItem(COLUMN_KEY, open ? 'closed' : 'open');
  };
  const openInColumn = useCallback((chat: string) => {
    setPageOf(chat);
    setChosen(true);
  }, []);
  const openPage = hasNativeBrowser() ? openInColumn : undefined;
  const picture = open && !pageOf ? 'beside' : 'small';
  const place = useMemo<ScreenPlace>(() => ({ picture, openPage }), [picture, openPage]);
  const x = useGlide(open && !overlay ? width : 0, room > 0);
  // Left from under it, a page you took does not wait for your return.
  useEffect(() => closePageWindow, []);

  const toggleLabel = open ? 'Hide details' : 'Show details';
  return (
    // Its own layer, so the Browser host's page draws over the column that holds its place.
    <div
      style={accentStyle(teammate.look.hue)}
      className="relative isolate flex h-full min-h-0 overflow-hidden"
    >
      <motion.div
        style={{ x }}
        // On a phone the column covers it whole.
        inert={open && width === room}
        onPointerDown={() => {
          if (open && overlay) close();
        }}
        className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <ScreenPlace value={place}>
          {children ?? (
            <>
              <WindowBar className="absolute inset-x-0 top-0 z-20" />
              <Conversation
                teammate={teammate}
                onSettings={() => {
                  setEditing(true);
                }}
              />
            </>
          )}
        </ScreenPlace>
      </motion.div>
      {/* Once the room is known, so a column that is there from the start does not slide in. */}
      {room > 0 && (
        <AnimatePresence initial={false}>
          {open && (
            <TeammateColumn
              key="column"
              teammate={teammate}
              width={width}
              overlay={overlay}
              workId={workId}
              pageOf={pageOf}
              openPage={openPage}
              onBack={back}
              onClose={close}
            />
          )}
        </AnimatePresence>
      )}
      {/* Over the chat and the column alike, so the button does not move. Last, for the drag strips under it. */}
      <div
        data-electron-drag-region
        className="window-strip absolute right-0 top-0 z-20 flex items-center pr-2"
      >
        <Tooltip label={toggleLabel} placement="bottom">
          <Button
            variant="ghost"
            size="md"
            icon={PanelRight}
            aria-label={toggleLabel}
            aria-pressed={open}
            onClick={toggle}
            className="touch-target"
          />
        </Tooltip>
      </div>
      {editing && (
        <TeammateDialog
          teammate={teammate}
          onClose={() => {
            setEditing(false);
          }}
        />
      )}
      {pageWindow && <PageWindow chat={pageWindow} name={name} />}
    </div>
  );
}

/**
 * The column takes its room beside the chat in one step. The chat's middle glides to its
 * new place with it: where to draw the chat, for a column this wide or none (0).
 */
function useGlide(column: number, known: boolean): MotionValue<number> {
  const x = useMotionValue(0);
  const last = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!known) return;
    const before = last.current;
    last.current = column;
    const toggled = before !== null && (before === 0) !== (column === 0);
    if (!toggled || prefersReducedMotion()) return;
    x.jump(x.get() + (column - before) / 2);
    animate(x, 0, SPRING.panel);
  }, [x, column, known]);
  return x;
}

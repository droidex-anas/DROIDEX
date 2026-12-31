import { useMemo, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import type { SessionSummary, TranscriptEvent } from '@droidex/protocol';
import BrowserCard from '../../components/agent-screen/BrowserCard';
import ComputerCard from '../../components/agent-screen/ComputerCard';
import SimulatorCard from '../../components/agent-screen/SimulatorCard';
import { SettingsGroup } from '../../components/bots/chat/SettingsGroup';
import { Unfold } from '../../components/bots/chat/Unfold';
import { indexScreenTurns, startsTurn } from '../../components/chatFeed';
import { useStoreSelector } from '../../hooks/useStore';
import { chatDisplayTitle } from '../../lib/chatMetadata';

const CARDS = { browser: BrowserCard, computer: ComputerCard, simulator: SimulatorCard };
const NOTHING_YET: TranscriptEvent[] = [];

/** The page, Mac app or simulator each of these chats works in, from its first step there until its turn ends. */
export function WorkingScreens({ chats }: { chats: readonly SessionSummary[] }) {
  return (
    <AnimatePresence>
      {chats.map((chat) => (
        <ChatScreens key={chat.appSessionId} chat={chat} />
      ))}
    </AnimatePresence>
  );
}

function ChatScreens({ chat }: { chat: SessionSummary }) {
  const id = chat.appSessionId;
  const title = useStoreSelector((state) => chatDisplayTitle(chat, state.chatMetadata[id]));
  const transcript = useStoreSelector(({ transcripts }) =>
    Object.hasOwn(transcripts, id) ? transcripts[id] : NOTHING_YET,
  );
  const screens = useMemo(() => {
    const turn = transcript.slice(Math.max(0, transcript.findLastIndex(startsTurn)));
    return [...indexScreenTurns(turn).values()];
  }, [transcript]);
  const [wasThere] = useState(screens.length > 0);
  if (screens.length === 0) return null;
  return (
    <Unfold arriving={!wasThere}>
      <SettingsGroup title={chat.teammate?.own ? 'Its screen' : title}>
        {screens.map(({ screen, events }) => {
          const Card = CARDS[screen];
          return (
            <div key={screen} className="px-3">
              <Card events={events} working ended={false} />
            </div>
          );
        })}
      </SettingsGroup>
    </Unfold>
  );
}

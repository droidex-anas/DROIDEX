import { Bell, Chat, Play, ShieldCheck } from '@droidex/icons';
import { prefersReducedMotion } from '../../../lib/motion';
import { Announcement } from '../../ui/Announcement';
import { Button } from '../../ui/Button';
import { openBotChat } from '../botChatOpen';
import { readBotStatus } from '../botStatus';
import { setBotUi } from '../chat/botUi';
import { BotPortraits } from './BotPortraits';

const POINTS = [
  { icon: Chat, text: 'Ask once. It picks the agents, checks their work and reports back.' },
  { icon: ShieldCheck, text: 'It asks before it merges, deploys or spends.' },
  { icon: Bell, text: 'It remembers what you say, and reminds you.' },
];

function meet(welcome: 'film' | null) {
  setBotUi({ launch: false, welcome, meetAgain: readBotStatus().met });
  openBotChat();
}

/** Tells you about the bot once more, after you left it for later. */
export default function BotLaunch() {
  return (
    <Announcement
      title="Meet Bot"
      lead="One chat for all your coding agents. Text it what you need, and it gets them going."
      points={POINTS}
      art={<BotPortraits />}
      actions={
        <>
          <Button
            variant="primary"
            size="lg"
            onClick={() => {
              meet(null);
            }}
          >
            Say hi
          </Button>
          {!prefersReducedMotion() && (
            <Button
              size="lg"
              icon={Play}
              onClick={() => {
                meet('film');
              }}
            >
              Watch intro
            </Button>
          )}
        </>
      }
      onClose={() => {
        setBotUi({ launch: false });
      }}
    />
  );
}

import { Announcement } from '../../ui/Announcement';
import { Button } from '../../ui/Button';
import { openBotChat } from '../botChatOpen';
import { BotPortraits } from './BotPortraits';

/** Tells you about the bot once more, after you left it for later. */
export default function BotLaunch({ onClose }: { onClose: () => void }) {
  return (
    <Announcement
      name="Bot"
      title="One chat for all your coding agents"
      lead="Text it what you need. It picks the agents, checks their work and asks before anything risky."
      sky="violet"
      art={<BotPortraits />}
      action={
        <Button
          variant="primary"
          onClick={() => {
            onClose();
            openBotChat();
          }}
        >
          Say hi
        </Button>
      }
      onClose={onClose}
    />
  );
}

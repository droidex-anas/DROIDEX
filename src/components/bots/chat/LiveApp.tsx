import ComputerCard from '../../agent-screen/ComputerCard';
import { useBotUi } from './botUi';

/** The app on your Mac the bot worked in last: live while it is at it, and one line after. */
export function LiveApp() {
  const { inApp } = useBotUi();
  return inApp && <ComputerCard events={inApp.steps} working={inApp.live} ended={false} />;
}

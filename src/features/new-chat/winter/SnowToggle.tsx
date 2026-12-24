import { Snowflake } from '@droidex/icons';
import { Button } from '../../../components/ui/Button';
import { Tooltip } from '../../../components/ui/Tooltip';
import { selectNewChatHome } from '../../../components/chatViewState';
import { useStoreSelector } from '../../../hooks/useStore';
import { activeGrid } from '../../tabs/tabStrip';
import { updateNewChatLook, useNewChatLook } from '../newChatLook';
import { useSeasonTime, winterSeason } from './season';

/** Turns the winter scene off and on, while a new chat could show it. */
export function SnowToggle() {
  const { backdrop, snow } = useNewChatLook();
  const onNewChat = useStoreSelector((state) => {
    const tileId = activeGrid(state.tabStrip)?.focusedTileId ?? null;
    return selectNewChatHome(state, state.activeAppSessionId, tileId) !== null;
  });
  const season = winterSeason(useSeasonTime());
  if (!onNewChat || backdrop !== 'none' || !season) return null;
  const label = snow ? 'Turn snow off' : 'Turn snow on';
  return (
    <Tooltip label={label} placement="bottom">
      <Button
        variant="ghost"
        size="md"
        icon={Snowflake}
        aria-label={label}
        onClick={() => {
          updateNewChatLook({ snow: !snow });
        }}
      />
    </Tooltip>
  );
}

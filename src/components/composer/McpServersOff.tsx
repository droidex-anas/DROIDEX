import { useStoreDispatch } from '../../hooks/useStore';
import { Chip } from '../ui/Chip';
import { Tooltip } from '../ui/Tooltip';

// MCP servers the harness could not start: a standing fact about the chat, so
// it sits quietly in the composer's row instead of in the transcript.
export function McpServersOff({ names }: { names: readonly string[] }) {
  const dispatch = useStoreDispatch();
  const count = names.length;
  return (
    <Tooltip label={`Didn’t start: ${names.join(', ')}`}>
      <Chip
        onClick={() => {
          dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'MCP servers' } });
        }}
      >
        {count === 1 ? '1 MCP server off' : `${String(count)} MCP servers off`}
      </Chip>
    </Tooltip>
  );
}

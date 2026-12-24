import { Globe, Square, SquareTerminal } from '@droidex/icons';
import type { AgentProcess } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Row } from '../../components/ui/Row';
import { formatDuration } from '../../lib/tools';
import { commandTypedByAgent } from './backgroundActivity';

interface RunningControls {
  elapsedMs: number;
  stopping: boolean;
  onStop: () => void;
}

/* One process a command left running: a row for each port it listens on, which
   opens that page, or one row for its command. The time and Stop belong to the
   process, so they stand on its first row only. */
export function ProcessRow({
  process,
  onOpenPort,
  onOpen,
  controls,
}: {
  process: AgentProcess;
  onOpenPort: (port: number) => void;
  /** Opens a process that has no port. Without it that row is a readout. */
  onOpen?: () => void;
  controls?: RunningControls;
}) {
  const command = commandTypedByAgent(process);
  const rows =
    process.ports.length > 0
      ? process.ports.map((port) => (
          <Row
            key={port}
            icon={<Globe className="size-icon-md" />}
            label={`localhost:${String(port)}`}
            value={command}
            title={`Open localhost:${String(port)} in the browser · ${process.command}`}
            onClick={() => {
              onOpenPort(port);
            }}
          />
        ))
      : [
          <Row
            key="command"
            icon={<SquareTerminal className="size-icon-md" />}
            label={command}
            title={process.command}
            onClick={onOpen}
          />,
        ];
  return (
    <div data-testid="background-process">
      {controls
        ? rows.map((row, index) => (
            <div key={row.key} className="flex items-center gap-1 pr-1">
              <div className="min-w-0 flex-1">{row}</div>
              <span className="w-14 shrink-0 text-right text-caption tabular-nums text-muted">
                {index === 0 && formatDuration(controls.elapsedMs)}
              </span>
              <span className="flex size-control-sm shrink-0">
                {index === 0 && (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Square className="size-icon-sm fill-current" aria-hidden="true" />}
                    loading={controls.stopping}
                    disabled={controls.stopping}
                    title="Stop"
                    aria-label={`Stop ${command}`}
                    onClick={controls.onStop}
                  />
                )}
              </span>
            </div>
          ))
        : rows}
    </div>
  );
}

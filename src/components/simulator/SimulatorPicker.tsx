import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { SimulatorState } from '@droidex/protocol';
import { ChevronDown, Phone, Plus, Tablet } from '@droidex/icons';
import { useStoreSelector } from '../../hooks/useStore';
import type { SimulatorApi } from '../../lib/desktopContract';
import { ipcErrorMessage } from '../../lib/ipcError';
import { simulatorApi } from '../../lib/simulator';
import { toast } from '../../lib/toast';
import { Button } from '../ui/Button';
import { Menu } from '../ui/Menu';

const AddSimulator = lazy(() => import('./AddSimulator'));

type ListedDevice = Awaited<ReturnType<SimulatorApi['devices']>>[number];

/** Names the chat's simulator, and picks, adds or shuts one down. */
export function SimulatorPicker({
  state: { appSessionId, device },
  variant = 'ghost',
}: {
  state: SimulatorState;
  variant?: 'ghost' | 'secondary';
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const { devices, problem } = useDevices(open);

  const attach = (udid: string, takeOverFrom?: string) => {
    if (udid === device?.udid) return;
    simulatorApi()
      ?.attach(appSessionId, udid, { takeOverFrom })
      .then((result) => {
        if ('inUseBy' in result) toast.error('Another chat has just started using this simulator.');
      })
      .catch(reportProblem);
  };

  return (
    <>
      <Button
        ref={buttonRef}
        variant={variant}
        size="sm"
        shrinkable
        className="min-w-0"
        aria-haspopup="menu"
        aria-expanded={open}
        icon={device?.family === 'ipad' ? Tablet : Phone}
        onClick={() => {
          setOpen((value) => !value);
        }}
      >
        <span className="flex items-center gap-2">
          <span className="truncate">{device?.name ?? 'Choose a simulator'}</span>
          <ChevronDown className="size-icon-sm shrink-0" aria-hidden="true" />
        </span>
      </Button>
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={buttonRef}
        label="Simulators"
        width={280}
      >
        {problem && <Menu.Note role="alert">{problem}</Menu.Note>}
        {!devices && !problem && <Menu.Note>Looking for simulators…</Menu.Note>}
        {/* The highlight starts on the first item, so none shows before the devices do. */}
        {devices && !problem && (
          <>
            <DeviceList
              devices={devices}
              appSessionId={appSessionId}
              attached={device?.udid}
              onPick={(picked) => {
                // The menu says that such a device moves here, so picking it is the user's yes.
                attach(picked.udid, picked.usedBy);
              }}
            />
            <Menu.Footer>
              <Menu.Item
                icon={Plus}
                onSelect={() => {
                  setAdding(true);
                }}
              >
                Add simulator
              </Menu.Item>
              {device && (
                <Menu.Item
                  onSelect={() => {
                    simulatorApi()?.detach(appSessionId).catch(reportProblem);
                  }}
                >
                  Detach from this chat
                </Menu.Item>
              )}
              {devices
                .filter(({ state }) => state !== 'off')
                .map(({ udid, name }) => (
                  <Menu.Item
                    key={udid}
                    onSelect={() => {
                      simulatorApi()?.shutDown(udid).catch(reportProblem);
                    }}
                  >
                    Shut down {name}
                  </Menu.Item>
                ))}
            </Menu.Footer>
          </>
        )}
      </Menu>
      {adding && (
        <Suspense fallback={null}>
          <AddSimulator
            onClose={() => {
              setAdding(false);
            }}
            onAdded={(added) => {
              setAdding(false);
              attach(added.udid);
            }}
          />
        </Suspense>
      )}
    </>
  );
}

// The Mac's simulators as they are each time the menu opens. The last list shows
// until the new one is in.
function useDevices(open: boolean) {
  const [devices, setDevices] = useState<ListedDevice[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    simulatorApi()
      ?.devices()
      .then((listed) => {
        setDevices(listed);
        setProblem(null);
      })
      .catch((error: unknown) => {
        setProblem(ipcErrorMessage(error));
      });
  }, [open]);
  return { devices, problem };
}

function DeviceList({
  devices,
  appSessionId,
  attached,
  onPick,
}: {
  devices: ListedDevice[];
  appSessionId: string;
  attached: string | undefined;
  onPick: (device: ListedDevice) => void;
}) {
  if (devices.length === 0) return <Menu.Note>No simulators yet.</Menu.Note>;
  const groupOf = ({ state, runtime, usedBy }: ListedDevice) => {
    if (usedBy !== undefined && usedBy !== appSessionId) return 'Move here from another chat';
    return state === 'off' ? runtime : 'Running';
  };
  return [...new Set(devices.map(groupOf))].map((group) => (
    <div key={group} role="group" aria-label={group}>
      <Menu.Label>{group}</Menu.Label>
      {devices
        .filter((device) => groupOf(device) === group)
        .map((device) => (
          <DeviceItem
            key={device.udid}
            device={device}
            here={appSessionId}
            checked={device.udid === attached}
            onSelect={() => {
              onPick(device);
            }}
          />
        ))}
    </div>
  ));
}

function DeviceItem({
  device,
  here,
  checked,
  onSelect,
}: {
  device: ListedDevice;
  here: string;
  checked: boolean;
  onSelect: () => void;
}) {
  const { usedBy } = device;
  const usedElsewhere = usedBy !== undefined && usedBy !== here;
  const chat = useStoreSelector((state) =>
    usedElsewhere && usedBy in state.sessions ? state.sessions[usedBy].title : undefined,
  );
  return (
    <Menu.Item
      icon={device.family === 'ipad' ? Tablet : Phone}
      checked={checked}
      onSelect={onSelect}
    >
      <Menu.Text description={chat ?? (device.state === 'off' ? undefined : device.runtime)}>
        {device.name}
      </Menu.Text>
    </Menu.Item>
  );
}

function reportProblem(error: unknown): void {
  toast.error(ipcErrorMessage(error));
}

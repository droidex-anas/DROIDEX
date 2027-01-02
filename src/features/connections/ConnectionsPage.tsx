import { useState, type ReactNode } from 'react';
import { Plus } from '@droidex/icons';
import type { YourPcs, YourPcsReply } from '@droidex/protocol/wire';
import { StateDot } from '../../components/ActivityStatusGlyph';
import { RemoteSettings } from '../../components/RemoteSettings';
import { LoadingRows } from '../../components/settingsKit';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/Page';
import { Tabs } from '../../components/ui/SegmentedControl';
import { thisComputer } from '../../lib/thisComputer';
import { isRemoteSetUp, useRemoteAccess } from '../remote/useRemoteAccess';
import { AddPcDialog } from '../your-pcs/AddPcDialog';
import { ConnectPcDialog } from '../your-pcs/ConnectPcDialog';
import { LinkProblem, StateUnread } from '../your-pcs/LinkTrouble';
import { PcRows } from '../your-pcs/PcRows';
import { PcPicture } from '../your-pcs/PcPicture';
import { usePcRows, useYourPcs } from '../your-pcs/yourPcs';
import { Devices, type DevicesProps } from './Devices';
import { PictureCard } from './PictureCard';

/** Who controls this computer, or what it controls. */
type Side = 'here' | 'there';
const PANEL_ID = 'connections-panel';
const tabId = (side: Side) => `connections-${side}-tab`;

/** Why the links can't be shown, in their place. */
function troubleIn(reply: YourPcsReply<YourPcs> | null, onRetry: () => void): ReactNode {
  if (reply && !reply.ok) return <StateUnread error={reply.error} onRetry={onRetry} />;
  if (reply?.value.problem) return <LinkProblem problem={reply.value.problem} />;
  return null;
}

/**
 * Settings → Connections, in DROIDEX's own window. Remote (phones and browsers) and Link
 * (the user's other PCs) pair and approve on their own; only this page joins them.
 */
export function ConnectionsPage() {
  const remote = useRemoteAccess();
  const { reply, load } = useYourPcs();
  const links = reply?.ok ? reply.value : null;
  const list = usePcRows(links?.pcs ?? []);
  const [side, setSide] = useState<Side>('here');
  const [dialog, setDialog] = useState<'add' | 'connect' | null>(null);
  const close = () => {
    setDialog(null);
  };
  const add = () => {
    setDialog('add');
  };

  const trouble = troubleIn(reply, load);
  const pending = remote.state?.pending.filter(({ expiresAt }) => expiresAt > Date.now()) ?? [];

  let content: ReactNode;
  if (!reply || (side === 'here' && !remote.state && !remote.error))
    content = <LoadingRows label="Loading your connections" />;
  else if (side === 'here')
    content = (
      <ControlHere remote={remote} pending={pending} links={links} list={list} trouble={trouble} />
    );
  else content = <ControlledPcs list={list} trouble={trouble} onAdd={add} />;

  return (
    <div>
      <PageHeader
        title="Connections"
        actions={
          links &&
          !trouble && (
            <>
              <Button
                onClick={() => {
                  setDialog('connect');
                }}
              >
                Connect this PC
              </Button>
              {(side === 'here' || list.rows.length > 0) && (
                <Button icon={Plus} onClick={add}>
                  Add a PC
                </Button>
              )}
            </>
          )
        }
      />
      <Tabs
        size="md"
        label="Connections"
        value={side}
        onChange={setSide}
        tabId={tabId}
        panelId={PANEL_ID}
        options={[
          {
            value: 'here',
            label: `Control ${thisComputer()}`,
            trailing: pending.length > 0 && side !== 'here' && (
              <StateDot asking label="Waiting for you" />
            ),
          },
          { value: 'there', label: 'Control other devices' },
        ]}
      />
      <div
        id={PANEL_ID}
        role="tabpanel"
        aria-labelledby={tabId(side)}
        className="mt-6 flex flex-col gap-6"
      >
        {content}
      </div>
      {links && dialog === 'connect' && <ConnectPcDialog showing={links.showing} onClose={close} />}
      {links && dialog === 'add' && <AddPcDialog onClose={close} />}
    </div>
  );
}

/** What may control this computer, then Remote, which lets phones and browsers in. */
function ControlHere({
  remote,
  links,
  ...devices
}: Pick<DevicesProps, 'remote' | 'pending' | 'list' | 'trouble'> & {
  links: YourPcs | null;
}) {
  const { pending, list, trouble } = devices;
  const isRemoved = links?.isRemoved === true;
  // Before Remote is set up and a computer is linked there is nothing to list, and no way in yet.
  const isShown =
    pending.length > 0 ||
    list.rows.some(({ pc }) => pc.kind === 'computer') ||
    isRemoved ||
    Boolean(trouble) ||
    (remote.state !== null && isRemoteSetUp(remote.state));
  return (
    <>
      {isShown && <Devices {...devices} remote={remote} isRemoved={isRemoved} />}
      <RemoteSettings remote={remote} isAlone={!isShown} />
    </>
  );
}

/** The PCs an agent here can run things on, or what linking one is for. */
function ControlledPcs({
  list,
  trouble,
  onAdd,
}: {
  list: ReturnType<typeof usePcRows>;
  trouble: ReactNode;
  onAdd: () => void;
}) {
  if (!trouble && list.rows.length === 0)
    return (
      <PictureCard
        picture={<PcPicture kind="computer" stage="linked" wide />}
        title="Ask here, run it there"
        line="Your agents can use the power of your other PCs."
      >
        <Button variant="primary" className="w-48" onClick={onAdd}>
          Add a PC
        </Button>
      </PictureCard>
    );
  const linked = list.rows.filter(({ removal }) => !removal);
  const example = (linked.find(({ pc }) => pc.isOn) ?? linked.at(0))?.pc.name;
  return (
    <section>
      <Card>{trouble ?? <PcRows side="there" list={list} />}</Card>
      {!trouble && example && (
        <p className="mt-2 px-4 text-pretty text-caption text-muted">
          Ask in any chat: “Run the tests on {example}.”
        </p>
      )}
    </section>
  );
}

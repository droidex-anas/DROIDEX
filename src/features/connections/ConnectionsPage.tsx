import { useState, type ReactNode } from 'react';
import { ClipboardPaste, Plus, Server } from '@droidex/icons';
import type { YourPcs, YourPcsReply } from '@droidex/protocol/wire';
import { StateDot } from '../../components/ActivityStatusGlyph';
import { RemoteSettings } from '../../components/RemoteSettings';
import { LoadingRows } from '../../components/settingsKit';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';
import { PageHeader } from '../../components/ui/Page';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { Tabs } from '../../components/ui/SegmentedControl';
import { Spinner } from '../../components/ui/Spinner';
import { thisComputer } from '../../lib/thisComputer';
import { capitalise } from '../projects/projectNames';
import { isRemoteSetUp, useRemoteAccess } from '../remote/useRemoteAccess';
import { AddPcDialog } from '../your-pcs/AddPcDialog';
import { LinkProblem, StateUnread } from '../your-pcs/LinkTrouble';
import { PasteLinkDialog } from '../your-pcs/PasteLinkDialog';
import { PcRows } from '../your-pcs/PcRows';
import { AskedHereRunThere } from '../your-pcs/PcPicture';
import { useJoin, usePcRows, useYourPcs, type WaitingPc } from '../your-pcs/yourPcs';
import { Devices, type DevicesProps } from './Devices';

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
  const join = useJoin();
  const [side, setSide] = useState<Side>('here');
  const [dialog, setDialog] = useState<'add' | 'paste' | WaitingPc | null>(null);
  const close = () => {
    setDialog(null);
  };
  const add = () => {
    setDialog('add');
  };

  const trouble = troubleIn(reply, load);
  const isWorker = links?.kind === 'worker' && links.pcs.length > 0;
  const pending = remote.state?.pending.filter(({ expiresAt }) => expiresAt > Date.now()) ?? [];
  const isWaitedFor = pending.length > 0 || Boolean(links?.waiting.length);

  let content: ReactNode;
  if (!remote.error && (!remote.state || !reply))
    content = <LoadingRows label="Loading your connections" />;
  else if (side === 'here')
    content = (
      <ControlHere
        remote={remote}
        pending={pending}
        links={links}
        list={list}
        isWorker={isWorker}
        trouble={trouble}
        onReview={setDialog}
      />
    );
  else if (isWorker)
    content = (
      <EmptyState
        icon={Server}
        title={`${capitalise(thisComputer())} is a worker`}
        description="It runs work for your computers, and can’t ask other PCs."
      />
    );
  else content = <ControlledPcs list={list} trouble={trouble} onAdd={add} />;

  return (
    <div>
      <PageHeader
        title="Connections"
        description={`Who can control ${thisComputer()}, and what it can control.`}
        actions={
          links &&
          !trouble &&
          !isWorker && (
            <>
              <Button
                icon={
                  links.joining ? <Spinner className="size-icon-md animate-spin" /> : ClipboardPaste
                }
                onClick={() => {
                  setDialog('paste');
                }}
              >
                {links.joining ? 'Linking' : 'Paste a link'}
              </Button>
              {list.rows.length > 0 && (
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
            trailing: isWaitedFor && side !== 'here' && <StateDot asking label="Waiting for you" />,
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
      {links && dialog === 'paste' && (
        <PasteLinkDialog
          state={links}
          join={join}
          onClose={() => {
            close();
            if (join.joined) join.reset();
          }}
        />
      )}
      {links && dialog !== null && dialog !== 'paste' && (
        <AddPcDialog state={links} allow={dialog === 'add' ? undefined : dialog} onClose={close} />
      )}
    </div>
  );
}

/** What may control this computer, then Remote, which lets phones and browsers in. */
function ControlHere({
  remote,
  links,
  isWorker,
  ...devices
}: Pick<DevicesProps, 'remote' | 'pending' | 'list' | 'trouble' | 'onReview'> & {
  links: YourPcs | null;
  isWorker: boolean;
}) {
  const { pending, list, trouble } = devices;
  const waiting = links?.waiting ?? [];
  const isRemoved = links?.isRemoved === true;
  // Before Remote is set up and a computer is linked there is nothing to list, and no way in yet.
  const isShown =
    pending.length + waiting.length > 0 ||
    list.rows.some(({ pc }) => pc.kind === 'computer') ||
    isRemoved ||
    Boolean(trouble) ||
    (remote.state !== null && isRemoteSetUp(remote.state));
  return (
    <>
      {isShown && (
        <Devices
          {...devices}
          remote={remote}
          waiting={waiting}
          isWorkerHere={isWorker}
          isRemoved={isRemoved}
        />
      )}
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
      <EmptyState
        className="pb-6 pt-4"
        illustration={<AskedHereRunThere />}
        title="Ask here, run it there"
        description="Agents can run tests, builds and other heavy work on another PC of yours."
      >
        <Button variant="primary" onClick={onAdd}>
          Add a PC
        </Button>
      </EmptyState>
    );
  const linked = list.rows.filter(({ removal }) => !removal);
  const example = (linked.find(({ pc }) => pc.isOn) ?? linked.at(0))?.pc.name;
  return (
    <section>
      <SectionHeader title="Your PCs" />
      <Card>{trouble ?? <PcRows side="there" list={list} />}</Card>
      {!trouble && example && (
        <p className="mt-2 px-4 text-pretty text-caption text-muted">
          Ask in any chat: “Run the tests on {example}.”
        </p>
      )}
    </section>
  );
}

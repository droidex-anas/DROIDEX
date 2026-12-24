import { useRef, useState } from 'react';
import type { BotChildKind, BotLogin, BotSnapshot } from '@droidex/protocol';
import { Task } from '@droidex/icons';
import { PROVIDER_MARKS } from '../../../features/providers/providerIdentity';
import { ModelIcon } from '../../ModelIcon';
import { Menu } from '../../ui/Menu';
import { Row, RowCaret } from '../../ui/Row';
import { accountName, isFor, loginKey, usable } from '../accounts';
import { BotGlyph } from '../BotGlyph';
import { lookOf, nameOf } from '../botView';
import { BOT_AGENTS } from '../kit/botAgents';
import { attempt, saveDelegation } from './act';
import { FoldedList } from './SettingsGroup';

const WORK: { kind: BotChildKind; label: string }[] = [
  { kind: 'implement', label: 'Building and fixing' },
  { kind: 'review', label: 'Checking work' },
  { kind: 'investigate', label: 'Finding things out' },
  { kind: 'write', label: 'Writing texts' },
];

/** Which agent gets which kind of work. The bot picks the one that fits unless you do. */
export function WhoDoesWhat({ snapshot }: { snapshot: BotSnapshot }) {
  const { customize, delegation } = snapshot;
  const chosen = delegation.pins.length;
  const team = BOT_AGENTS.flatMap((agent) => usable(customize, delegation.logins, agent));
  if (team.length < 2 && chosen === 0) return null;
  const name = nameOf(snapshot);
  return (
    <FoldedList
      icon={<Task />}
      label="Who does what"
      meta={chosen === 0 ? `${name} decides` : `${String(chosen)} chosen`}
      note="Work you give to one agent waits for it, even when another is free."
    >
      {WORK.map(({ kind, label }) => (
        <li key={kind}>
          <Work kind={kind} label={label} team={team} snapshot={snapshot} />
        </li>
      ))}
    </FoldedList>
  );
}

function Work({
  kind,
  label,
  team,
  snapshot,
}: {
  kind: BotChildKind;
  label: string;
  team: BotLogin[];
  snapshot: BotSnapshot;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { customize, delegation } = snapshot;
  const pin = delegation.pins.find((one) => one.kind === kind);
  const decides = `${nameOf(snapshot)} decides`;
  const who = pin?.login ? accountName(customize, pin.login) : decides;
  const give = (login: BotLogin | null) => {
    // Any save has open approvals ask again, so the choice it already has is none.
    if (login ? pin && isFor(pin, login) : !pin) return;
    const others = delegation.pins.filter((one) => one !== pin);
    void attempt(saveDelegation({ pins: login ? [...others, { kind, login }] : others }));
  };
  return (
    <>
      <Row
        ref={anchor}
        label={label}
        meta={who}
        trailing={<RowCaret open={open} />}
        aria-label={`${label}: ${who}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
        className="pl-9"
      />
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={anchor}
        label={label}
        placement="bottom-end"
        width={220}
      >
        <Menu.Item
          checked={!pin}
          onSelect={() => {
            give(null);
          }}
        >
          <BotGlyph look={lookOf(snapshot)} mood="idle" />
          <Menu.Text>{decides}</Menu.Text>
        </Menu.Item>
        {team.map((login) => (
          <Menu.Item
            key={loginKey(login)}
            checked={pin !== undefined && isFor(pin, login)}
            onSelect={() => {
              give(login);
            }}
          >
            <ModelIcon provider={PROVIDER_MARKS[login.provider]} size={16} />
            <Menu.Text>{accountName(customize, login)}</Menu.Text>
          </Menu.Item>
        ))}
      </Menu>
    </>
  );
}

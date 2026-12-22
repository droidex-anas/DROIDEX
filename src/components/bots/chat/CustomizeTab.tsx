import { useRef, useState, type ReactNode } from 'react';
import { Bell, ChatText, Hierarchy, Moon, Notebook, Palette, Remote } from '@droidex/icons';
import { useStoreDispatch } from '../../../hooks/useStore';
import { Menu } from '../../ui/Menu';
import { Row, RowCaret } from '../../ui/Row';
import { BotAppMark } from '../BotAppMark';
import { START_POLICIES } from '../kit/DelegationCard';
import {
  connectApp,
  openDialog,
  setAreas,
  setCheckIn,
  setQuietHours,
  setStartPolicy,
  type BotChatState,
} from './chatStore';
import { AreaPicker, toggled } from './AreaPicker';
import { APP_NAMES, CHECK_INS, type BotApp } from './types';

const APPS = Object.keys(APP_NAMES) as BotApp[];
const APPS_SHOWN = 3;

const QUIET_HOURS = [
  { value: 'off', label: 'Off' },
  { value: 'night', label: '10pm – 8am' },
] as const;

/** How the bot works for you, as plain rows: what it can use, who it is, when it texts, how to reach it. */
export function CustomizeTab({ chat }: { chat: BotChatState }) {
  const dispatch = useStoreDispatch();
  const [allApps, setAllApps] = useState(false);
  const apps = allApps ? APPS : APPS.slice(0, APPS_SHOWN);
  const hidden = APPS.length - APPS_SHOWN;

  return (
    <div className="flex flex-col gap-5 pt-1">
      <Group title="Looks after">
        <div className="px-3 pt-1">
          <AreaPicker
            value={chat.areas}
            onToggle={(area) => {
              setAreas(toggled(chat.areas, area));
            }}
          />
        </div>
      </Group>

      <Group title="Can use">
        {apps.map((app) =>
          chat.connected.includes(app) ? (
            <Row
              key={app}
              icon={<BotAppMark app={app} />}
              label={APP_NAMES[app]}
              meta="Connected"
            />
          ) : (
            <Row
              key={app}
              icon={<BotAppMark app={app} />}
              label={APP_NAMES[app]}
              labelClassName="text-secondary"
              meta="Set up"
              aria-label={`Set up ${APP_NAMES[app]}`}
              onClick={() => {
                connectApp(app);
              }}
            />
          ),
        )}
        <Row
          icon={null}
          label={allApps ? 'Show less' : `Show ${String(hidden)} more`}
          labelClassName="text-secondary"
          trailing={<RowCaret open={allApps} />}
          aria-expanded={allApps}
          onClick={() => {
            setAllApps((shown) => !shown);
          }}
        />
      </Group>

      <Group>
        <Row
          icon={<Palette />}
          label="Character"
          onClick={() => {
            openDialog('character');
          }}
        />
        <Row
          icon={<Notebook />}
          label="Instructions"
          onClick={() => {
            openDialog('instructions');
          }}
        />
        <MenuRow
          icon={<Hierarchy />}
          label="Starting agents"
          value={chat.startPolicy}
          options={START_POLICIES}
          onChange={setStartPolicy}
        />
        <MenuRow
          icon={<Bell />}
          label="Texts you"
          value={chat.checkIn}
          options={CHECK_INS}
          onChange={setCheckIn}
        />
        <MenuRow
          icon={<Moon />}
          label="Quiet hours"
          value={chat.quietHours}
          options={QUIET_HOURS}
          onChange={setQuietHours}
        />
      </Group>

      <Group title={`Reach ${chat.name}`}>
        <Row
          icon={<Remote />}
          label="DROIDEX on your phone"
          meta="Set up"
          onClick={() => {
            dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'Remote', step: 'claim-username' } });
          }}
        />
        <Row icon={<ChatText />} label="Text messages" meta="Unavailable" />
      </Group>
    </div>
  );
}

function Group({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col">
      {title && <h3 className="px-3 pb-1 text-label text-muted">{title}</h3>}
      {children}
    </section>
  );
}

/** A setting with a few choices: the row shows the current one and opens them in a menu. */
function MenuRow<T extends string>({
  icon,
  label,
  value,
  options,
  onChange,
}: {
  icon: ReactNode;
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.value === value);
  return (
    <>
      <Row
        ref={anchor}
        icon={icon}
        label={label}
        meta={current?.label}
        trailing={<RowCaret open={open} />}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen((shown) => !shown);
        }}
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
        {options.map((option) => (
          <Menu.Item
            key={option.value}
            checked={option.value === value}
            onSelect={() => {
              onChange(option.value);
            }}
          >
            {option.label}
          </Menu.Item>
        ))}
      </Menu>
    </>
  );
}

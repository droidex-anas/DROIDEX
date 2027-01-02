import { ConnectionsPage } from '../features/connections/ConnectionsPage';
import { RemoteBrowserSettings } from './RemoteBrowserSettings';
import { PersonalisationSettings } from '../features/library/PersonalisationSettings';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import {
  ArrowLeft,
  ChevronRight,
  Search,
  X,
  Settings,
  CircleArrowUp,
  Personalisation,
  ConnectedNodes,
  Palette,
  Bell,
  Configuration,
  Keyboard,
  Lightbulb,
  Privacy,
  ComputerUse,
  Mcp,
  Server,
  KeyRound,
  Worktree,
  Archive,
  Skill,
  type IconComponent,
} from '@droidex/icons';
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { useEscapeLayer } from './ui/useEscapeLayer';
import { INLINE_CARD_DURATION_S } from './inlineCardMotion';
import { EASE_SMOOTH_OUT } from '../lib/motion';
import { WindowBar } from './ui/WindowBar';
import { useScrolling } from './ui/useScrolling';
import AutonomySelector from './AutonomySelector';
import { isRemoteClient } from '../lib/desktop';
import { GeneralSettingsSection } from './GeneralSettingsSection';
import { SetupSettingsSection } from './SetupSettingsSection';
import { AppearanceSection } from './AppearanceSettings';
import { ComputerUseSettings } from './computer-use/ComputerUseSettings';
import { DiagnosticsSettings } from './DiagnosticsSettings';
import { DroidProxySettings } from './DroidProxySettings';
import { KeyboardShortcutsSettings } from './KeyboardShortcutsSettings';
import { McpServersSettings } from './McpServersSettings';
import { SkillsSettings } from '../features/skills/SkillsSettings';
import { SecretsSettings } from './secrets/SecretsSettings';
import { NotificationsSettings } from './NotificationsSettings';
import { SuggestionsSettings } from '../features/suggestions/SuggestionsSettings';
import { WorktreesSettings } from './WorktreesSettings';
import { SettingRow } from './settingsKit';
import { Select } from './ui/Select';
import { HarnessModelSettings } from './HarnessModelSettings';
import { ArchivedChatsSettings } from './ArchivedChatsSettings';
import {
  isSameSetting,
  NO_HIDDEN_TABS,
  searchSettings,
  type SettingsTab,
  type SettingsTarget,
} from '../lib/settingsSearch';
import { SettingsSearchResults } from './SettingsSearchResults';
import { ToolActivitySettings } from './ToolActivitySettings';
import { Button } from './ui/Button';
import { Input } from './ui/Field';
import { cn } from './ui/cn';
import { FoundContext } from './ui/found';
import { Page, PageHeader } from './ui/Page';
import { SECTION_GAP, SidebarHeading } from './SidebarSectionHeading';
import { Row } from './ui/Row';
import { Card } from './ui/Card';
import { SectionHeader } from './ui/SectionHeader';

interface NavItem {
  label: SettingsTab;
  icon: IconComponent;
}
const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: 'Personal',
    items: [
      { label: 'General', icon: Settings },
      { label: 'Setup & updates', icon: CircleArrowUp },
      { label: 'Personalisation', icon: Personalisation },
      { label: 'Connections', icon: ConnectedNodes },
      { label: 'Appearance', icon: Palette },
      { label: 'Notifications', icon: Bell },
      { label: 'Suggestions', icon: Lightbulb },
      { label: 'Configuration', icon: Configuration },
      { label: 'Keyboard shortcuts', icon: Keyboard },
      { label: 'Privacy & diagnostics', icon: Privacy },
    ],
  },
  {
    group: 'Integrations',
    items: [
      { label: 'Computer use', icon: ComputerUse },
      { label: 'MCP servers', icon: Mcp },
      { label: 'Skills', icon: Skill },
      { label: 'Passwords & keys', icon: KeyRound },
      { label: 'DroidProxy', icon: Server },
    ],
  },
  {
    group: 'Coding',
    items: [{ label: 'Worktrees', icon: Worktree }],
  },
  {
    group: 'Archived',
    items: [{ label: 'Archived chats', icon: Archive }],
  },
];
const TAB_ICONS: ReadonlyMap<SettingsTab, IconComponent> = new Map(
  NAV.flatMap(({ items }) => items.map(({ label, icon }) => [label, icon] as const)),
);
// Notifications are the laptop's desktop banners; a paired browser turns on its
// own alerts under Connections. Secrets are typed and managed only where the Keychain
// holding them is, and only the laptop can grant control of itself.
const LAPTOP_ONLY_TABS: ReadonlySet<SettingsTab> = new Set([
  'Notifications',
  'Computer use',
  'Passwords & keys',
]);
// A touch screen has no keyboard to rebind.
const TOUCH_HIDDEN_TABS: ReadonlySet<SettingsTab> = new Set(['Keyboard shortcuts']);

/* ── configuration content ── */
function ConfigurationSection() {
  const dispatch = useStoreDispatch();
  const defaultAutonomy = useStoreSelector((state) => state.defaultAutonomy);
  const sideChatPlacement = useStoreSelector((state) => state.sideChatDefaultPlacement);
  return (
    <>
      <PageHeader title="Configuration" />
      <SectionHeader title="Default models" />
      <HarnessModelSettings />
      <SectionHeader title="Transcript" />
      <ToolActivitySettings />
      <SectionHeader title="Sessions" />
      <Card className="mb-8">
        <SettingRow
          label="Default autonomy"
          description="How much new sessions may do without asking. The composer can override it for a single session."
        >
          {/* The description wraps before the level's name truncates. */}
          <div className="shrink-0">
            <AutonomySelector
              scope="settings"
              value={defaultAutonomy}
              onSelect={(level) => {
                dispatch({ type: 'SET_DEFAULT_AUTONOMY', autonomy: level });
              }}
            />
          </div>
        </SettingRow>
        <SettingRow
          label="Side chats open in"
          description="Where /btw and /side open a new side chat: the side pane beside the chat, or a popup window over it. Either can be moved once it is open."
        >
          <Select
            label="Side chats open in"
            value={sideChatPlacement}
            options={[
              { value: 'docked', label: 'Side pane' },
              { value: 'floating', label: 'Popup window' },
            ]}
            onChange={(placement) => {
              dispatch({ type: 'SET_SIDE_CHAT_DEFAULT_PLACEMENT', placement });
            }}
          />
        </SettingRow>
      </Card>
    </>
  );
}

function LaptopOnlySection({ title }: { title: string }) {
  return (
    <>
      <PageHeader title={title} />
      <p className="text-body text-secondary">
        Open DROIDEX on your laptop to change {title} settings.
      </p>
    </>
  );
}

/* ── main full-page settings ── */
export default function SettingsPanel() {
  const dispatch = useStoreDispatch();
  const { mcpCwd } = useStoreSelector((state) => {
    const activeSession = state.activeAppSessionId
      ? state.sessions[state.activeAppSessionId]
      : undefined;
    return {
      mcpCwd: activeSession?.cwd ?? state.workspaceCwds[0],
    };
  }, shallowEqual);
  const request = useStoreSelector((state) => state.settingsRequest);
  const sidebarWidth = useStoreSelector((state) => state.sidebarWidth);
  const { phone, touch } = useViewportLayout();
  const reduceMotion = useReducedMotion() === true;
  // On a phone the list is its own screen, so no section is open until one is
  // tapped; null means the list. The desktop always shows a section, so there
  // null (left over from the phone layout) means General.
  const [active, setActive] = useState<SettingsTab | null>(
    () => request?.tab ?? (phone ? null : 'General'),
  );
  const shownTab = active ?? 'General';
  const selectedTab = phone ? active : shownTab;
  const [query, setQuery] = useState('');
  /** The setting a search led to on the open page. */
  const [found, setFound] = useState<{ label: string }>();
  const navRef = useRef<HTMLElement>(null);
  useScrolling(navRef);
  const phoneDetailOpen = phone && active !== null;

  // Escape on a phone's open section goes back to the list before it closes settings.
  useEscapeLayer(phoneDetailOpen, () => {
    setActive(null);
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dispatch({ type: 'TOGGLE_SETTINGS' });
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [dispatch]);

  const close = () => {
    dispatch({ type: 'TOGGLE_SETTINGS' });
  };
  const q = query.trim();
  const remote = isRemoteClient();
  const hiddenTabs = hiddenSettingsTabs(remote, touch);
  const showsTab = (label: SettingsTab) => !hiddenTabs.has(label);
  const groups = searchSettings(q, hiddenTabs);

  const open = (target: SettingsTarget) => {
    setActive(target.tab);
    setFound(target.label ? { label: target.label } : undefined);
  };
  // The best match opens as the words are typed, so its page is already there.
  const changeQuery = (next: string) => {
    setQuery(next);
    // A phone shows the list or a page, so there the match has to be tapped.
    if (phone) return;
    const first = searchSettings(next, hiddenTabs).at(0);
    if (first) open(first.best);
    else setFound(undefined);
  };
  const isSearching = q !== '';
  useEscapeLayer(isSearching && !phoneDetailOpen, () => {
    setQuery('');
    setFound(undefined);
  });

  const picked = selectedTab && { tab: selectedTab, ...found };
  // The field keeps the focus, so the words can be changed on the way.
  const stepThroughResults = (event: ReactKeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || phone || event.nativeEvent.isComposing) return;
    const targets = groups.flatMap(({ tab, settings }): SettingsTarget[] => [
      { tab },
      ...settings.map(({ label }) => ({ tab, label })),
    ]);
    if (targets.length === 0) return;
    event.preventDefault();
    const at = targets.findIndex((target) => picked && isSameSetting(target, picked));
    const next = targets.at(Math.min(Math.max(at + step, 0), targets.length - 1));
    if (next) open(next);
  };

  let content: ReactNode;
  switch (showsTab(shownTab) ? shownTab : 'Laptop only') {
    case 'Laptop only':
      content = <LaptopOnlySection title={shownTab} />;
      break;
    case 'Personalisation':
      content = <PersonalisationSettings />;
      break;
    case 'Connections':
      content = remote ? <RemoteBrowserSettings /> : <ConnectionsPage />;
      break;
    case 'Appearance':
      content = <AppearanceSection />;
      break;
    case 'General':
      content = <GeneralSettingsSection />;
      break;
    case 'Setup & updates':
      content = <SetupSettingsSection onClose={close} />;
      break;
    case 'Worktrees':
      content = <WorktreesSettings />;
      break;
    case 'Configuration':
      content = <ConfigurationSection />;
      break;
    case 'Notifications':
      content = <NotificationsSettings />;
      break;
    case 'Suggestions':
      content = <SuggestionsSettings />;
      break;
    case 'Privacy & diagnostics':
      content = <DiagnosticsSettings />;
      break;
    case 'Computer use':
      content = <ComputerUseSettings />;
      break;
    case 'MCP servers':
      content = <McpServersSettings cwd={mcpCwd} />;
      break;
    case 'Skills':
      content = <SkillsSettings cwd={mcpCwd} />;
      break;
    case 'Passwords & keys':
      content = <SecretsSettings />;
      break;
    case 'DroidProxy':
      content = <DroidProxySettings />;
      break;
    case 'Keyboard shortcuts':
      content = <KeyboardShortcutsSettings />;
      break;
    case 'Archived chats':
      content = <ArchivedChatsSettings />;
      break;
  }

  const page = <FoundContext value={found}>{content}</FoundContext>;

  const search = (
    <div className="px-2 pb-3">
      <div className="relative">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute left-3 top-1/2 size-icon-sm -translate-y-1/2 text-muted"
        />
        <Input
          aria-label="Search settings"
          value={query}
          onChange={(e) => {
            changeQuery(e.target.value);
          }}
          onKeyDown={stepThroughResults}
          placeholder="Search settings…"
          className="pl-8 pr-9"
        />
        {q ? (
          <span className="absolute inset-y-0 right-1 flex items-center">
            <Button
              variant="ghost"
              size="sm"
              icon={X}
              aria-label="Clear search"
              onClick={() => {
                changeQuery('');
              }}
            />
          </span>
        ) : null}
      </div>
    </div>
  );

  const nav = (
    <nav
      ref={navRef}
      className={cn(
        'scrollbar-while-scrolling flex-1 overflow-y-auto pb-3 pl-2 pr-0.5 [scrollbar-gutter:stable]',
        'phone:overscroll-contain phone:pb-safe phone:pr-2 phone:[scrollbar-gutter:auto]',
        SECTION_GAP,
      )}
    >
      {isSearching && (
        <SettingsSearchResults
          groups={groups}
          query={q}
          icons={TAB_ICONS}
          picked={picked}
          onPick={open}
        />
      )}
      {isSearching && (
        <p role="status" className={groups.length > 0 ? 'sr-only' : 'px-3 text-body text-muted'}>
          {groups.length > 0
            ? `Found on ${String(groups.length)} ${groups.length === 1 ? 'page' : 'pages'}`
            : 'No setting matches.'}
        </p>
      )}
      {!isSearching &&
        NAV.map(({ group, items }) => {
          const filtered = items.filter((it) => showsTab(it.label));
          if (filtered.length === 0) return null;
          return (
            <div key={group}>
              <SidebarHeading>{group}</SidebarHeading>
              <div className="flex flex-col">
                {filtered.map(({ label, icon: Icon }) => (
                  <Row
                    key={label}
                    icon={<Icon className="size-icon-md" />}
                    label={label}
                    active={selectedTab === label}
                    aria-current={selectedTab === label ? 'page' : undefined}
                    onClick={() => {
                      open({ tab: label });
                    }}
                    trailing={
                      phone ? (
                        <ChevronRight
                          aria-hidden="true"
                          className="size-icon-sm shrink-0 text-muted"
                        />
                      ) : undefined
                    }
                  />
                ))}
              </div>
            </div>
          );
        })}
    </nav>
  );

  if (phone) {
    // List and section push like the pull-request inbox: the section slides in
    // from the right and the list returns from the left.
    const travel = reduceMotion ? 0 : 16;
    const transition = {
      duration: reduceMotion ? 0 : INLINE_CARD_DURATION_S,
      ...(reduceMotion ? {} : { ease: EASE_SMOOTH_OUT }),
    };
    return (
      <AnimatePresence initial={false} mode="wait">
        {active === null ? (
          <motion.div
            key="list"
            initial={{ opacity: 0, x: -travel }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -travel }}
            transition={transition}
            className="flex min-h-0 min-w-0 flex-1 flex-col pt-safe"
          >
            <PhoneSettingsHeader title="Settings" backLabel="Back to app" onBack={close} />
            {search}
            {nav}
          </motion.div>
        ) : (
          <motion.div
            key="detail"
            initial={{ opacity: 0, x: travel }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: travel }}
            transition={transition}
            className="flex min-h-0 min-w-0 flex-1 flex-col pt-safe"
          >
            <PhoneSettingsHeader
              title={shownTab}
              backLabel="Back to settings"
              onBack={() => {
                setActive(null);
              }}
            />
            <Page measure="reading" className="pb-safe">
              {page}
            </Page>
          </motion.div>
        )}
      </AnimatePresence>
    );
  }

  return (
    <>
      {/* Left nav, as wide as the app's sidebar so the content edge stays put. */}
      <aside style={{ width: sidebarWidth }} className="flex shrink-0 flex-col bg-surface/40">
        <WindowBar />
        {/* Stands where the sidebar's first row does, so opening Settings moves nothing. */}
        <div className="px-2 pb-4 pt-2">
          <Row icon={<ArrowLeft className="size-icon-md" />} label="Back to app" onClick={close} />
        </div>
        {search}
        {nav}
      </aside>

      <Page key={shownTab} measure="reading">
        {page}
      </Page>
    </>
  );
}

function hiddenSettingsTabs(remote: boolean, touch: boolean): ReadonlySet<SettingsTab> {
  if (!remote && !touch) return NO_HIDDEN_TABS;
  return new Set([...(remote ? LAPTOP_ONLY_TABS : []), ...(touch ? TOUCH_HIDDEN_TABS : [])]);
}

/** The phone's top row in settings, drawn like the app's PhoneTopBar. */
function PhoneSettingsHeader({
  title,
  backLabel,
  onBack,
}: {
  title: string;
  backLabel: string;
  onBack: () => void;
}) {
  return (
    <header className="flex shrink-0 items-center px-2">
      <div className="window-strip flex min-w-0 flex-1 items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          icon={ArrowLeft}
          aria-label={backLabel}
          onClick={onBack}
          className="touch-target"
        />
        <h1 className="min-w-0 flex-1 truncate text-body-strong text-primary">{title}</h1>
      </div>
    </header>
  );
}

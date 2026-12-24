import { RemoteSettings } from './RemoteSettings';
import { RemoteBrowserSettings } from './RemoteBrowserSettings';
import { ProfileSettings } from './ProfileSettings';
import { PersonalisationSettings } from '../features/library/PersonalisationSettings';
import { useRemoteAccess } from '../features/remote/useRemoteAccess';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import {
  ArrowLeft,
  Search,
  X,
  Settings,
  CircleArrowUp,
  CircleUser,
  Personalisation,
  Remote,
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
  type IconComponent,
} from '@droidex/icons';
import { useEffect, useRef, useState } from 'react';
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
import { SecretsSettings } from './secrets/SecretsSettings';
import { NotificationsSettings } from './NotificationsSettings';
import { SuggestionsSettings } from '../features/suggestions/SuggestionsSettings';
import { WorktreesSettings } from './WorktreesSettings';
import { SettingRow } from './settingsKit';
import { Select } from './ui/Select';
import { HarnessModelSettings } from './HarnessModelSettings';
import { ArchivedChatsSettings } from './ArchivedChatsSettings';
import {
  bestTabForQuery,
  NO_HIDDEN_TABS,
  searchSettings,
  tabMatchesQuery,
  type SettingsSearchHit,
  type SettingsTab,
} from '../lib/settingsSearch';
import { ToolActivitySettings } from './ToolActivitySettings';
import { Button } from './ui/Button';
import { Input } from './ui/Field';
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
      { label: 'Profile', icon: CircleUser },
      { label: 'Personalisation', icon: Personalisation },
      { label: 'Remote', icon: Remote },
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
      { label: 'Secrets', icon: KeyRound },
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
// The public profile is published with the laptop's Remote identity, which a
// paired browser cannot use.
// Secrets are typed and managed only where the Keychain holding them is, and
// only the laptop can grant control of itself.
const LAPTOP_ONLY_TABS: ReadonlySet<SettingsTab> = new Set(['Profile', 'Computer use', 'Secrets']);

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
              placement="bottom-end"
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

/** Soft jump list above the active section while a search is active. */
function SettingsSearchResults({
  hits,
  activeTab,
  onOpen,
}: {
  hits: SettingsSearchHit[];
  activeTab: SettingsTab;
  onOpen: (hit: SettingsSearchHit) => void;
}) {
  return (
    <div className="mb-8">
      <div className="mb-2 px-3 text-caption tabular-nums text-muted">
        {hits.length === 1 ? '1 match' : `${String(hits.length)} matches`}
      </div>
      <div className="flex flex-col">
        {hits.map((hit) => {
          const onActiveTab = hit.tab === activeTab;
          return (
            <button
              key={`${hit.tab}::${hit.label}`}
              type="button"
              onClick={() => {
                onOpen(hit);
              }}
              className={`group flex w-full select-none items-center justify-between gap-3 rounded-md px-3 py-2 text-left transition-colors duration-150 ease-out ${
                onActiveTab ? 'bg-active' : 'hover:bg-elevated'
              }`}
            >
              <div className="min-w-0">
                <div className="truncate text-body-strong text-primary">{hit.label}</div>
                <div className="mt-0.5 truncate text-caption text-muted">{hit.tab}</div>
              </div>
              <span
                className={`shrink-0 text-caption transition-opacity ${
                  onActiveTab ? 'text-muted' : 'text-muted/0 group-hover:text-muted'
                }`}
              >
                {onActiveTab ? 'Here' : 'Open'}
              </span>
            </button>
          );
        })}
      </div>
    </div>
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
  const [active, setActive] = useState<SettingsTab>(request?.tab ?? 'General');
  const [query, setQuery] = useState('');
  const navRef = useRef<HTMLElement>(null);
  useScrolling(navRef);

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
  const hiddenTabs = remote ? LAPTOP_ONLY_TABS : NO_HIDDEN_TABS;
  const showsTab = (label: SettingsTab) => !hiddenTabs.has(label);
  const hits = searchSettings(q, hiddenTabs);

  // Content-aware search: typing "play sound" jumps to Notifications so the
  // matching controls are on screen (nav filter alone only matched tab titles).
  const changeQuery = (next: string) => {
    setQuery(next);
    const bestTab = bestTabForQuery(next, hiddenTabs);
    if (bestTab) setActive(bestTab);
  };
  let content: React.ReactNode;
  switch (showsTab(active) ? active : 'Laptop only') {
    case 'Laptop only':
      content = <LaptopOnlySection title={active} />;
      break;
    case 'Profile':
      content = <ProfileSection />;
      break;
    case 'Personalisation':
      content = <PersonalisationSettings />;
      break;
    case 'Remote':
      content = remote ? (
        <RemoteBrowserSettings />
      ) : (
        <RemoteSettings claimUsername={request?.tab === 'Remote'} />
      );
      break;
    case 'Appearance':
      content = <AppearanceSection found={hits.map((hit) => hit.label)} />;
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
      content = <NotificationsSettings highlightQuery={q} />;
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
    case 'Secrets':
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

  const openHit = (hit: SettingsSearchHit) => {
    setActive(hit.tab);
  };

  return (
    <>
      {/* Left nav, as wide as the app's sidebar so the content edge stays put. */}
      <aside style={{ width: sidebarWidth }} className="flex shrink-0 flex-col bg-surface/40">
        <WindowBar />
        {/* Stands where the sidebar's first row does, so opening Settings moves nothing. */}
        <div className="px-2 pb-4 pt-2">
          <Row icon={<ArrowLeft className="size-icon-md" />} label="Back to app" onClick={close} />
        </div>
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
                    setQuery('');
                  }}
                />
              </span>
            ) : null}
          </div>
        </div>
        <nav
          ref={navRef}
          className={`scrollbar-while-scrolling flex-1 overflow-y-auto pb-3 pl-2 pr-0.5 [scrollbar-gutter:stable] ${SECTION_GAP}`}
        >
          {NAV.map(({ group, items }) => {
            const filtered = items.filter(
              (it) => showsTab(it.label) && tabMatchesQuery(it.label, q),
            );
            if (filtered.length === 0) return null;
            return (
              <div key={group}>
                <SidebarHeading>{group}</SidebarHeading>
                <div className="flex flex-col">
                  {filtered.map((item) => (
                    <Row
                      key={item.label}
                      icon={<item.icon className="size-icon-md" />}
                      label={item.label}
                      active={active === item.label}
                      aria-current={active === item.label ? 'page' : undefined}
                      onClick={() => {
                        setActive(item.label);
                      }}
                    />
                  ))}
                </div>
              </div>
            );
          })}
          {q && hits.length === 0 && (
            <div className="px-3 py-4 text-body text-muted">No matching settings.</div>
          )}
        </nav>
      </aside>

      <Page measure="reading">
        {q && hits.length > 0 && (
          <SettingsSearchResults hits={hits} activeTab={active} onOpen={openHit} />
        )}
        {content}
      </Page>
    </>
  );
}

function ProfileSection() {
  const { state, error } = useRemoteAccess();
  if (!state) {
    if (error) {
      return (
        <p role="alert" className="text-body text-muted">
          {error}
        </p>
      );
    }
    return (
      <Card role="status" aria-label="Loading profile" className="skeleton-delayed">
        <div className="skeleton-block h-28" aria-hidden="true" />
        <div className="h-44" aria-hidden="true" />
      </Card>
    );
  }
  return (
    <ProfileSettings
      publishingReady={Boolean(state.pairingUrl)}
      usernameLocked={state.authenticatorReady}
      profile={state.profile}
      webClientUrl={state.clientUrl.trim() || 'https://droidex.vercel.app'}
      onProfileChange={(profile) => {
        const api = window.droidex;
        if (!api) return Promise.reject(new Error('Open the desktop app to edit your profile.'));
        return api.configureRemote({ profile });
      }}
    />
  );
}

import { WindowBar } from '../../../components/ui/WindowBar';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import {
  Chat,
  ChevronDown,
  ChevronUp,
  CircleCheckFilled,
  Copy,
  Ellipsis,
  ExternalLink,
  RefreshCw,
} from '@droidex/icons';

import { Button } from '../../../components/ui/Button';
import { Menu } from '../../../components/ui/Menu';
import { Tabs } from '../../../components/ui/SegmentedControl';
import { Tooltip } from '../../../components/ui/Tooltip';
import { openExternal } from '../../../lib/onboarding';
import type { PrMergeMethod, PullRequest } from '../../../types/vcs';
import { PR_DETAIL_TABS, prDetailTabId, prDetailTabPanelId, type PrDetailTab } from '../lib/prTabs';
import { PrMergeButton } from './PrMergeButton';
import { PrReviewButton } from './PrReviewButton';
import { BackButton } from '../../../components/ui/BackButton';

export interface PrToolbarQueueNav {
  index: number;
  total: number;
  onPrev: (() => void) | null;
  onNext: (() => void) | null;
}

const COPIED_MS = 1200;
const compactCount = new Intl.NumberFormat('en', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

function ChangeCounts({ pr }: { pr: PullRequest }) {
  return (
    <span
      aria-hidden="true"
      className="hidden text-caption tabular-nums [@container(min-width:800px)]:inline"
    >
      <span style={{ color: 'var(--diff-add-fg)' }}>+{compactCount.format(pr.additions)}</span>{' '}
      <span style={{ color: 'var(--diff-del-fg)' }}>−{compactCount.format(pr.deletions)}</span>
    </span>
  );
}

function PrTabs({
  tab,
  pr,
  showCounts,
  onTabChange,
}: {
  tab: PrDetailTab;
  pr: PullRequest | null;
  showCounts: boolean;
  onTabChange: (tab: PrDetailTab) => void;
}) {
  return (
    <Tabs
      size="md"
      label="Pull request views"
      options={PR_DETAIL_TABS.map((item) => ({
        value: item.id,
        label: item.label,
        trailing: item.id === 'changes' && showCounts && pr ? <ChangeCounts pr={pr} /> : null,
      }))}
      value={tab}
      tabId={prDetailTabId}
      panelId={prDetailTabPanelId(tab)}
      onChange={onTabChange}
      className="shrink-0"
    />
  );
}

// Copying swaps the icon to a check for a moment (feel.md "Copied"), no toast.
function useCopied(): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );
  const copy = (text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
      }, COPIED_MS);
    });
  };
  return [copied, copy];
}

// The narrow pane and a narrow window fold everything but review and merge into
// one menu, so the strip keeps a single row at their width.
function OverflowActions({
  pr,
  loading,
  onRefresh,
  onOpenChat,
}: {
  pr: PullRequest | null;
  loading: boolean;
  onRefresh: () => void;
  onOpenChat: (pr: PullRequest) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const url = pr?.url ?? null;

  return (
    <>
      <Tooltip label="More actions" placement="bottom">
        <Button
          ref={triggerRef}
          variant="ghost"
          size="sm"
          icon={Ellipsis}
          loading={loading}
          aria-label="More actions"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => {
            setOpen((value) => !value);
          }}
        />
      </Tooltip>
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={triggerRef}
        placement="bottom-end"
        label="Pull request actions"
        width={240}
      >
        <Menu.Item
          icon={Chat}
          disabled={!pr}
          onSelect={() => {
            if (pr) onOpenChat(pr);
          }}
        >
          Chat about this pull request
        </Menu.Item>
        <Menu.Item icon={RefreshCw} onSelect={onRefresh}>
          Refresh
        </Menu.Item>
        <Menu.Item
          icon={Copy}
          disabled={!url}
          onSelect={() => {
            if (url) void navigator.clipboard.writeText(url);
          }}
        >
          Copy link
        </Menu.Item>
        <Menu.Item
          icon={ExternalLink}
          disabled={!url}
          onSelect={() => {
            if (url) void openExternal(url);
          }}
        >
          Open on GitHub
        </Menu.Item>
      </Menu>
    </>
  );
}

// The workspace has room to show each secondary action as its own icon button,
// with the chat handoff labelled beside them.
function InlineActions({
  pr,
  loading,
  onRefresh,
  onOpenChat,
}: {
  pr: PullRequest | null;
  loading: boolean;
  onRefresh: () => void;
  onOpenChat: (pr: PullRequest) => void;
}) {
  const [copied, copy] = useCopied();
  const url = pr?.url ?? null;

  return (
    <>
      <div className="flex items-center gap-1">
        <Tooltip label="Refresh" placement="bottom">
          <Button
            variant="ghost"
            size="sm"
            icon={RefreshCw}
            loading={loading}
            aria-label="Refresh"
            onClick={onRefresh}
          />
        </Tooltip>
        <Tooltip label={copied ? 'Copied' : 'Copy link'} placement="bottom">
          <Button
            variant="ghost"
            size="sm"
            icon={copied ? CircleCheckFilled : Copy}
            aria-label="Copy link"
            disabled={!url}
            onClick={() => {
              if (url) copy(url);
            }}
          />
        </Tooltip>
        <Tooltip label="Open on GitHub" placement="bottom">
          <Button
            variant="ghost"
            size="sm"
            icon={ExternalLink}
            aria-label="Open on GitHub"
            disabled={!url}
            onClick={() => {
              if (url) void openExternal(url);
            }}
          />
        </Tooltip>
      </div>
      <Tooltip label="Start a chat about this pull request" placement="bottom">
        <Button
          variant="ghost"
          size="sm"
          icon={Chat}
          disabled={!pr}
          onClick={() => {
            if (pr) onOpenChat(pr);
          }}
        >
          Chat
        </Button>
      </Tooltip>
    </>
  );
}

// The strip above the content: the views on the left, then the secondary
// actions, review and merge on the right, in rising order of consequence.
export function PrToolbar({
  autoFix,
  tab,
  pr,
  compact,
  loading,
  repositoryKey,
  cubicInstalled,
  requestingReview,
  merging,
  windowLead = null,
  onBack,
  queueNav,
  onTabChange,
  onRefresh,
  onOpenChat,
  onRunCubicReview,
  onReviewWithDroid,
  onMerge,
}: {
  tab: PrDetailTab;
  pr: PullRequest | null;
  compact: boolean;
  loading: boolean;
  autoFix?: ReactNode;
  repositoryKey: string;
  cubicInstalled: boolean;
  requestingReview: boolean;
  merging: boolean;
  windowLead?: number | null;
  onBack?: () => void;
  queueNav?: PrToolbarQueueNav | null;
  onTabChange: (tab: PrDetailTab) => void;
  onRefresh: () => void;
  onOpenChat: (pr: PullRequest) => void;
  onRunCubicReview: () => void;
  onReviewWithDroid: (pr: PullRequest) => void;
  onMerge: (method: PrMergeMethod) => Promise<boolean>;
}) {
  return (
    <WindowBar lead={windowLead} className="[container-type:inline-size]">
      {onBack && !compact ? (
        <BackButton to="Pull requests" named keys="Esc" onClick={onBack} />
      ) : null}
      {queueNav && queueNav.total > 1 && !compact ? (
        <div className="flex shrink-0 items-center gap-1">
          <Tooltip label="Previous pull request ([)" placement="bottom">
            <Button
              variant="ghost"
              size="sm"
              icon={ChevronUp}
              aria-label="Previous pull request"
              disabled={!queueNav.onPrev}
              onClick={() => {
                queueNav.onPrev?.();
              }}
            />
          </Tooltip>
          <span className="px-1 text-caption tabular-nums text-muted">
            {queueNav.index + 1}/{queueNav.total}
          </span>
          <Tooltip label="Next pull request (])" placement="bottom">
            <Button
              variant="ghost"
              size="sm"
              icon={ChevronDown}
              aria-label="Next pull request"
              disabled={!queueNav.onNext}
              onClick={() => {
                queueNav.onNext?.();
              }}
            />
          </Tooltip>
        </div>
      ) : null}
      <PrTabs tab={tab} pr={pr} showCounts={!compact} onTabChange={onTabChange} />
      <div className="ml-auto flex min-w-0 items-center gap-2">
        {compact ? (
          <OverflowActions
            pr={pr}
            loading={loading}
            onRefresh={onRefresh}
            onOpenChat={onOpenChat}
          />
        ) : (
          <>
            <div className="[@container(min-width:800px)]:hidden">
              <OverflowActions
                pr={pr}
                loading={loading}
                onRefresh={onRefresh}
                onOpenChat={onOpenChat}
              />
            </div>
            <div className="hidden items-center gap-2 [@container(min-width:800px)]:flex">
              <InlineActions
                pr={pr}
                loading={loading}
                onRefresh={onRefresh}
                onOpenChat={onOpenChat}
              />
            </div>
          </>
        )}
        {autoFix}
        <PrReviewButton
          pr={pr}
          cubicInstalled={cubicInstalled}
          requesting={requestingReview}
          onRunCubicReview={onRunCubicReview}
          onReviewWithDroid={() => {
            if (pr) onReviewWithDroid(pr);
          }}
        />
        <PrMergeButton pr={pr} repositoryKey={repositoryKey} merging={merging} onMerge={onMerge} />
      </div>
    </WindowBar>
  );
}

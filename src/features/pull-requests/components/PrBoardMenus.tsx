import { useRef, useState } from 'react';
import { ChevronDown, ListFilter, X } from '@droidex/icons';

import { GitHubMarkIcon } from '../../../components/environment/GithubIcons';
import { CountBadge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { Menu } from '../../../components/ui/Menu';
import { comparablePath } from '../../../lib/pathComparison';
import {
  PR_QUICK_FILTERS,
  PR_SORT_OPTIONS,
  type RepoOption,
  type PrQuickFilter,
  type PrSortOrder,
} from '../lib/prBoard';

function repoScopeLabel(repos: readonly RepoOption[], activeRepo: RepoOption | null): string {
  if (repos.length === 1) return repos[0].repoName;
  return activeRepo ? activeRepo.repoName : 'All repositories';
}

export function RepoScopeMenu({
  repos,
  repoScope,
  onSelect,
}: {
  repos: RepoOption[];
  repoScope: string | null;
  onSelect: (cwd: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  if (repos.length === 0) return null;

  const activeRepo = repoScope
    ? (repos.find((repo) => comparablePath(repo.cwd) === comparablePath(repoScope)) ?? null)
    : null;
  const label = repoScopeLabel(repos, activeRepo);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Filter by repository"
        onClick={() => {
          setOpen((value) => !value);
        }}
        className="inline-flex h-control-sm select-none items-center gap-1.5 rounded-full bg-surface px-2.5 text-label text-secondary transition-colors duration-quick hover:bg-elevated hover:text-primary"
      >
        <GitHubMarkIcon size={13} className="shrink-0 text-muted" />
        <span className="max-w-44 truncate">{label}</span>
        <ChevronDown className="size-3 shrink-0 text-muted" aria-hidden="true" />
      </button>
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={triggerRef}
        placement="bottom-start"
        label="Repository filter"
      >
        <Menu.Item
          checked={repoScope === null}
          onSelect={() => {
            onSelect(null);
          }}
        >
          <span className="min-w-0 flex-1 truncate">All repositories</span>
        </Menu.Item>
        <Menu.Divider />
        {repos.map((repo) => {
          const checked =
            repoScope !== null && comparablePath(repoScope) === comparablePath(repo.cwd);
          return (
            <Menu.Item
              key={repo.cwd}
              checked={checked}
              onSelect={() => {
                onSelect(repo.cwd);
              }}
            >
              <span className="min-w-0 flex-1 truncate">{repo.repoName}</span>
              {repo.count !== null && repo.count > 0 ? (
                <CountBadge size="sm">{repo.count}</CountBadge>
              ) : null}
            </Menu.Item>
          );
        })}
      </Menu>
    </>
  );
}

export function PrFilterMenu({
  quickFilter,
  sort,
  onQuickFilterChange,
  onSortChange,
}: {
  quickFilter: PrQuickFilter;
  sort: PrSortOrder;
  onQuickFilterChange: (next: PrQuickFilter) => void;
  onSortChange: (next: PrSortOrder) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const activeCount = (quickFilter !== 'all' ? 1 : 0) + (sort !== 'priority' ? 1 : 0);
  const activeFilterLabel =
    quickFilter !== 'all'
      ? (PR_QUICK_FILTERS.find((item) => item.id === quickFilter)?.label ?? null)
      : null;

  return (
    <div className="flex items-center gap-1.5">
      <Button
        ref={triggerRef}
        variant={activeCount > 0 ? 'secondary' : 'ghost'}
        size="sm"
        icon={ListFilter}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => !value);
        }}
      >
        Filter
        {activeCount > 0 ? (
          <CountBadge size="sm" tone="active">
            {activeCount}
          </CountBadge>
        ) : null}
      </Button>
      {activeFilterLabel ? (
        <button
          type="button"
          onClick={() => {
            onQuickFilterChange('all');
          }}
          aria-label={`Clear ${activeFilterLabel} filter`}
          className="inline-flex h-control-sm select-none items-center gap-1 rounded-md bg-elevated px-2 text-caption text-secondary transition-colors duration-quick hover:bg-active hover:text-primary"
        >
          <span>{activeFilterLabel}</span>
          <X className="size-3 shrink-0 text-muted" aria-hidden="true" />
        </button>
      ) : null}
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={triggerRef}
        placement="bottom-start"
        label="Filter and sort pull requests"
      >
        <Menu.Label>Status</Menu.Label>
        {PR_QUICK_FILTERS.map((item) => (
          <Menu.Item
            key={item.id}
            checked={quickFilter === item.id}
            onSelect={() => {
              onQuickFilterChange(item.id);
            }}
          >
            {item.label}
          </Menu.Item>
        ))}
        <Menu.Divider />
        <Menu.Label>Sort by</Menu.Label>
        {PR_SORT_OPTIONS.map((item) => (
          <Menu.Item
            key={item.id}
            checked={sort === item.id}
            onSelect={() => {
              onSortChange(item.id);
            }}
          >
            {item.label}
          </Menu.Item>
        ))}
      </Menu>
    </div>
  );
}

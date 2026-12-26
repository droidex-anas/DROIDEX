import { lazy, Suspense, type ReactNode } from 'react';
import { X } from '@droidex/icons';
import { useStoreSelector } from '../../hooks/useStore';
import { describeLink } from '../../lib/linkPresentation';
import type { UtilityTab } from '../../lib/utilityPanel';
import { LinkBadge } from '../transcript/LinkBadge';
import { Tooltip } from '../ui/Tooltip';
import { UTILITY_TOOL_OPTIONS } from './utilityToolOptions';

const MARK = 'size-icon-sm shrink-0';

// The set of file marks is large and arrives with the file viewer it names.
const FileTypeIcon = lazy(async () => ({
  default: (await import('../FileTypeIcon')).FileTypeIcon,
}));

// What the tab has open: the page or the file, and the tool's own name until
// there is one.
function useTabFace(tab: UtilityTab): { name: string; mark: ReactNode } {
  const page = useStoreSelector((state) =>
    tab.tool === 'browser' && state.activeAppSessionId && state.activeAppSessionId in state.browsers
      ? state.browsers[state.activeAppSessionId]
      : null,
  );
  const link = page ? describeLink(page.url) : null;
  if (page && link) {
    const title = page.title?.trim() ?? '';
    return {
      name: title === '' ? link.host : title,
      mark: <LinkBadge key={link.host} link={link} className={MARK} />,
    };
  }
  const file = tab.tool === 'files' ? tab.filePath?.split(/[\\/]/).at(-1) : undefined;
  const Icon = UTILITY_TOOL_OPTIONS[tab.tool].icon;
  const toolMark = Icon ? <Icon className={MARK} /> : null;
  if (!file) return { name: tab.label, mark: toolMark };
  return {
    name: file,
    mark: (
      <Suspense fallback={toolMark}>
        <FileTypeIcon filename={file} className={MARK} />
      </Suspense>
    ),
  };
}

export function UtilityTabChip({
  tab,
  active,
  onActivate,
  onClose,
}: {
  tab: UtilityTab;
  active: boolean;
  onActivate: () => void;
  onClose: () => void;
}) {
  const { name, mark } = useTabFace(tab);
  return (
    <div
      className={`group flex h-control-md max-w-44 shrink-0 select-none items-center gap-2 rounded-md px-2 text-body transition-colors ${
        active ? 'bg-active text-primary' : 'text-muted hover:bg-elevated hover:text-primary'
      }`}
    >
      <button
        role="tab"
        aria-selected={active}
        title={name}
        onClick={onActivate}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md"
      >
        {mark}
        <span className="truncate">{name}</span>
      </button>
      <Tooltip label={`Close ${name}`} placement="bottom">
        <button
          type="button"
          aria-label={`Close ${name}`}
          className="-mr-1 flex size-control-sm shrink-0 items-center justify-center rounded-md text-muted opacity-50 transition hover:bg-active hover:text-primary focus-visible:opacity-100 group-hover:opacity-100"
          onClick={(event) => {
            event.stopPropagation();
            onClose();
          }}
        >
          <X className="size-icon-sm" />
        </button>
      </Tooltip>
    </div>
  );
}

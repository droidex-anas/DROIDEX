import { WINDOW_CONTROLS_END_PX } from '../../lib/windowChrome';
import { PaletteFrame } from '../PaletteFrame';
import { Card } from '../ui/Card';
import { Kbd } from '../ui/Kbd';
import { PageHeader } from '../ui/Page';
import { PanelHeader } from '../ui/PanelHeader';
import { SECTION_GAP_BELOW } from '../SidebarSectionHeading';
import { Row } from '../ui/Row';
import { WindowBar } from '../ui/WindowBar';

function SkeletonLine({ width, height = 'h-3' }: { width: string; height?: string }) {
  return <div className={`skeleton-block ${height}`} style={{ width }} aria-hidden="true" />;
}

function SkeletonLines({ widths, height }: { widths: readonly string[]; height?: string }) {
  return (
    <>
      {widths.map((width, index) => (
        <SkeletonLine key={index} width={width} height={height} />
      ))}
    </>
  );
}

// The sidebar's own rows, so what loads lands on what stood in for it.
function SkeletonSidebarRows({ widths }: { widths: readonly string[] }) {
  return (
    <>
      {widths.map((width, index) => (
        <Row
          key={index}
          aria-hidden
          icon={<span className="skeleton-block size-icon-md" />}
          label={<span className="skeleton-block inline-block h-3" style={{ width }} />}
        />
      ))}
    </>
  );
}

export function SidebarShellSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading workspace navigation"
      className="sidebar-frost flex h-full flex-col"
    >
      <div className="skeleton-delayed flex min-h-0 flex-1 flex-col">
        <div
          data-electron-drag-region
          className="window-strip flex items-center justify-center pr-11"
          style={{ paddingLeft: WINDOW_CONTROLS_END_PX }}
        >
          <SkeletonLine width="4.5rem" height="h-3.5" />
        </div>
        <div className={`px-2 pt-2 short:pt-0.5 ${SECTION_GAP_BELOW}`}>
          <SkeletonSidebarRows widths={['42%', '18%', '32%', '58%', '52%', '34%', '28%']} />
        </div>
        <div className="flex min-h-control-md items-center px-5">
          <SkeletonLine width="34%" height="h-2.5" />
        </div>
        <div className="min-h-0 flex-1 overflow-hidden px-2">
          <SkeletonSidebarRows widths={['68%', '82%']} />
        </div>
      </div>
    </div>
  );
}

export function WorkspaceShellSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading workspace"
      className="flex h-full min-h-0 flex-col overflow-hidden bg-bg"
    >
      <div className="skeleton-delayed flex min-h-0 flex-1 flex-col">
        <div data-electron-drag-region className="window-strip flex items-center justify-center">
          <SkeletonLine width="9rem" height="h-3.5" />
        </div>
        <div className="flex min-h-0 flex-1 flex-col justify-center px-6 py-3">
          <div className="mx-auto w-full min-w-0 max-w-composer">
            <div className="rounded-lg bg-elevated p-3 shadow-sm">
              <SkeletonLine width="46%" height="h-4" />
              <div className="mt-4 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <div className="skeleton-block size-6" aria-hidden="true" />
                  <div className="skeleton-block size-6" aria-hidden="true" />
                  <SkeletonLine width="5rem" />
                </div>
                <div className="skeleton-block size-control-sm rounded-lg" aria-hidden="true" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function PanelSkeleton({ title }: { title: string }) {
  return (
    <div
      role="status"
      aria-label={`Loading ${title}`}
      className="skeleton-delayed flex h-full min-h-0 flex-col overflow-hidden bg-bg"
    >
      <div className="flex h-9 shrink-0 items-center gap-2 px-3">
        <SkeletonLine width="28%" height="h-3.5" />
      </div>
      <div className="flex-1 space-y-3 overflow-hidden p-4">
        <SkeletonLines widths={['72%', '88%', '64%', '80%']} />
      </div>
    </div>
  );
}

const CONTEXT_LINE_WIDTHS = ['68%', '86%', '52%', '74%'] as const;

/** `inSheet`: the body of a phone's Context sheet, which already names and frames it. */
export function ContextPanelSkeleton({ inSheet = false }: { inSheet?: boolean }) {
  if (inSheet) {
    return (
      <div role="status" aria-label="Loading context" className="space-y-3 px-5 pb-4 pt-2">
        <SkeletonLines widths={CONTEXT_LINE_WIDTHS} />
      </div>
    );
  }
  return (
    <div
      role="status"
      aria-label="Loading context"
      className="pointer-events-none flex h-full w-full shrink-0 items-start px-3 pb-3 pt-14"
    >
      <Card
        elevation="floating"
        className="pointer-events-auto flex max-h-full w-full flex-col px-1.5"
      >
        <PanelHeader leading={<SkeletonLine width="4rem" height="h-3.5" />} />
        <div className="space-y-3 overflow-hidden px-3 pb-4 pt-1">
          <SkeletonLines widths={CONTEXT_LINE_WIDTHS} />
        </div>
      </Card>
    </div>
  );
}

export function UtilityPaneSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading utility workspace"
      className="skeleton-delayed flex h-full min-h-0 flex-col overflow-hidden bg-bg"
    >
      <div className="window-strip flex items-center gap-2 px-2">
        <SkeletonLines widths={['18%', '18%']} height="h-8" />
      </div>
      <div className="flex-1 space-y-3 overflow-hidden p-4">
        <SkeletonLines widths={['72%', '88%', '64%']} />
      </div>
    </div>
  );
}

export function SettingsPanelSkeleton({ navWidth }: { navWidth: number }) {
  return (
    <div
      role="status"
      aria-label="Loading settings"
      className="skeleton-delayed flex min-h-0 flex-1 bg-bg"
    >
      {/* A phone's settings open on the list alone, full width. */}
      <aside
        style={{ width: navWidth }}
        className="flex shrink-0 flex-col space-y-3 bg-surface/40 p-4 phone:flex-1 phone:pt-safe"
      >
        <SkeletonLines widths={['60%', '80%', '70%', '75%']} />
      </aside>
      <main className="flex-1 space-y-4 p-6 phone:hidden">
        <SkeletonLine width="40%" height="h-4" />
        <SkeletonLines widths={['92%', '86%', '78%']} />
      </main>
    </div>
  );
}

export function CommandPaletteSkeleton({
  label = 'Loading command palette',
  onBackdropClick,
}: {
  label?: string;
  onBackdropClick?: () => void;
} = {}) {
  return (
    <div
      role="status"
      aria-label={label}
      className="skeleton-delayed fixed inset-0 z-dialog flex items-center justify-center bg-bg/60 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onBackdropClick?.();
      }}
    >
      <div className="flex max-h-full w-full max-w-palette">
        <PaletteFrame
          field={<SkeletonLine width="40%" height="h-4" />}
          toolbar={<SkeletonLine width="40%" height="h-4" />}
          footer={<Kbd className="invisible">↵</Kbd>}
        >
          <div className="space-y-4 px-2.5 pt-2">
            <SkeletonLines widths={['88%', '76%', '82%', '64%', '72%']} height="h-4" />
          </div>
        </PaletteFrame>
      </div>
    </div>
  );
}

export function OnboardingSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading setup"
      className="fixed inset-0 z-50 flex items-center justify-center bg-bg"
    >
      <div className="skeleton-delayed w-full max-w-lg space-y-4 px-8">
        <SkeletonLine width="48%" height="h-6" />
        <SkeletonLines widths={['92%', '84%', '70%']} />
      </div>
    </div>
  );
}

export function MissionControlSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading mission control"
      className="skeleton-delayed flex h-full flex-col p-6 phone:p-4"
    >
      <SkeletonLine width="36%" height="h-5" />
      <div className="mt-6 grid flex-1 grid-cols-2 gap-4 phone:grid-cols-1">
        {(
          [
            ['54%', '88%', '72%'],
            ['48%', '80%', '66%'],
          ] as const
        ).map((widths, index) => (
          <Card key={index} padded className="space-y-3">
            <SkeletonLines widths={widths} />
          </Card>
        ))}
      </div>
    </div>
  );
}

export function PullRequestsSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading pull requests"
      className="skeleton-delayed flex h-full flex-col"
    >
      <WindowBar />
      <div className="scrollbar-gutter-both overflow-hidden px-8 pt-3">
        <PageHeader title="Pull requests" />
        <div className="-mt-3 flex h-control-md items-center">
          <SkeletonLine width="18rem" height="h-control-sm" />
        </div>
      </div>
      <div className="scrollbar-gutter-both overflow-hidden px-5 pt-3">
        <SkeletonSidebarRows widths={['12%', '52%', '44%', '60%', '38%']} />
      </div>
    </div>
  );
}

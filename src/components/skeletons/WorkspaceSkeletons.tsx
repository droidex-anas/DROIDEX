function SkeletonLine({ width, height = 'h-3' }: { width: string; height?: string }) {
  return <div className={`skeleton-block ${height}`} style={{ width }} aria-hidden="true" />;
}

function SkeletonSidebarRow({ width }: { width: string }) {
  return (
    <div className="flex items-center gap-2.5 px-3 py-2">
      <div className="skeleton-block size-4 shrink-0" aria-hidden="true" />
      <SkeletonLine width={width} />
    </div>
  );
}

export function SidebarShellSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading workspace navigation"
      className="flex h-full flex-col"
      style={{
        background: 'var(--sidebar)',
        backdropFilter: 'var(--sidebar-blur)',
        WebkitBackdropFilter: 'var(--sidebar-blur)',
      }}
    >
      <div data-electron-drag-region className="flex h-9 shrink-0 items-center justify-center">
        <SkeletonLine width="4.5rem" height="h-3.5" />
      </div>
      <div className="px-2 pb-4 pt-2">
        <SkeletonSidebarRow width="42%" />
        <SkeletonSidebarRow width="36%" />
        <SkeletonSidebarRow width="48%" />
      </div>
      <div className="px-5 pb-2 pt-1">
        <SkeletonLine width="34%" height="h-2.5" />
      </div>
      <div className="min-h-0 flex-1 overflow-hidden px-2">
        <SkeletonSidebarRow width="68%" />
        <SkeletonSidebarRow width="82%" />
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
      <div data-electron-drag-region className="flex h-9 shrink-0 items-center justify-center">
        <SkeletonLine width="9rem" height="h-3.5" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col justify-center px-6 py-3">
        <div className="mx-auto w-full min-w-0" style={{ maxWidth: 'calc(42rem + 44px)' }}>
          <div className="rounded-xl bg-elevated p-3 shadow-sm">
            <SkeletonLine width="46%" height="h-4" />
            <div className="mt-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="skeleton-block size-6" aria-hidden="true" />
                <div className="skeleton-block size-6" aria-hidden="true" />
                <SkeletonLine width="5rem" height="h-3" />
              </div>
              <div className="skeleton-block size-7 rounded-lg" aria-hidden="true" />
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
      className="flex h-full min-h-0 flex-col overflow-hidden bg-bg"
    >
      <div className="flex h-9 shrink-0 items-center gap-2 px-3">
        <SkeletonLine width="28%" height="h-3.5" />
      </div>
      <div className="flex-1 space-y-3 overflow-hidden p-4">
        <SkeletonLine width="72%" />
        <SkeletonLine width="88%" />
        <SkeletonLine width="64%" />
        <SkeletonLine width="80%" />
      </div>
    </div>
  );
}

export function ContextPanelSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading context"
      className="pointer-events-none flex h-full w-full shrink-0 items-start px-3 pb-3 pt-11"
    >
      <div className="pointer-events-auto flex max-h-full w-full flex-col overflow-hidden rounded-xl bg-surface shadow-lg">
        <div className="mb-1 flex h-11 shrink-0 items-center justify-between pl-4 pr-3">
          <SkeletonLine width="4rem" height="h-3.5" />
        </div>
        <div className="space-y-3 overflow-hidden px-4 pb-4 pt-1">
          <SkeletonLine width="68%" />
          <SkeletonLine width="86%" />
          <SkeletonLine width="52%" />
          <SkeletonLine width="74%" />
        </div>
      </div>
    </div>
  );
}

export function UtilityPaneSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading utility workspace"
      className="flex h-full min-h-0 flex-col overflow-hidden bg-bg"
    >
      <div className="flex h-9 shrink-0 items-center gap-2 px-2">
        <SkeletonLine width="18%" height="h-7" />
        <SkeletonLine width="18%" height="h-7" />
      </div>
      <div className="flex-1 space-y-3 overflow-hidden p-4">
        <SkeletonLine width="72%" />
        <SkeletonLine width="88%" />
        <SkeletonLine width="64%" />
      </div>
    </div>
  );
}

export function SettingsPanelSkeleton({ navWidth }: { navWidth: number }) {
  return (
    <div role="status" aria-label="Loading settings" className="flex min-h-0 flex-1 bg-bg">
      <aside
        style={{ width: navWidth }}
        className="flex shrink-0 flex-col bg-surface/40 p-4 space-y-3"
      >
        <SkeletonLine width="60%" />
        <SkeletonLine width="80%" />
        <SkeletonLine width="70%" />
        <SkeletonLine width="75%" />
      </aside>
      <main className="flex-1 space-y-4 p-6">
        <SkeletonLine width="40%" height="h-4" />
        <SkeletonLine width="92%" />
        <SkeletonLine width="86%" />
        <SkeletonLine width="78%" />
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
      className="fixed inset-0 z-dialog flex items-center justify-center bg-bg/60 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onBackdropClick?.();
      }}
    >
      <div className="w-full max-w-palette rounded-2xl bg-raised p-4 shadow-lg">
        <SkeletonLine width="100%" height="h-10" />
        <div className="mt-3 space-y-2">
          <SkeletonLine width="88%" height="h-8" />
          <SkeletonLine width="76%" height="h-8" />
          <SkeletonLine width="82%" height="h-8" />
        </div>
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
      <div className="w-full max-w-lg space-y-4 px-8">
        <SkeletonLine width="48%" height="h-6" />
        <SkeletonLine width="92%" />
        <SkeletonLine width="84%" />
        <SkeletonLine width="70%" />
      </div>
    </div>
  );
}

export function MissionControlSkeleton() {
  return (
    <div role="status" aria-label="Loading mission control" className="flex h-full flex-col p-6">
      <SkeletonLine width="36%" height="h-5" />
      <div className="mt-6 grid flex-1 grid-cols-2 gap-4">
        <div className="rounded-xl bg-surface p-4 space-y-3">
          <SkeletonLine width="54%" />
          <SkeletonLine width="88%" />
          <SkeletonLine width="72%" />
        </div>
        <div className="rounded-xl bg-surface p-4 space-y-3">
          <SkeletonLine width="48%" />
          <SkeletonLine width="80%" />
          <SkeletonLine width="66%" />
        </div>
      </div>
    </div>
  );
}

export function PullRequestsSkeleton() {
  return (
    <div role="status" aria-label="Loading pull requests" className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-3 px-4">
        <SkeletonLine width="24%" height="h-4" />
      </div>
      <div className="flex-1 space-y-3 p-4">
        <SkeletonLine width="100%" height="h-14" />
        <SkeletonLine width="100%" height="h-14" />
        <SkeletonLine width="100%" height="h-14" />
      </div>
    </div>
  );
}

import { useEffect, useState, type ReactNode } from 'react';
import type { ArtifactRecord, ProjectView, ProjectWorkerView } from '@droidex/protocol';
import { GitPullRequest } from '@droidex/icons';
import { useStoreDispatch } from '../../hooks/useStore';
import { prKind, prKindLabel } from '../../lib/github';
import { openExternal } from '../../lib/onboarding';
import { PrStateIcon } from '../../components/environment/GithubIcons';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { buildLibraryObjectUrl, loadBridgeHttpInfo } from '../library/libraryClient';
import { ARTIFACT_KIND_META, formatFileSize } from '../library/libraryFormat';
import { useWorkerPullRequest } from './TaskBadges';

const SHELF_SIZE = 6;

/* What the Project made, at the bottom of its home: the workers' pull
   requests, then what it saved to the Library, each as a small card that
   opens where it opens anywhere else. Nothing made, no shelf. */
export function OutputsShelf({
  project,
  artifacts,
  onOpenArtifact,
}: {
  project: ProjectView;
  artifacts: readonly ArtifactRecord[];
  onOpenArtifact: (artifact: ArtifactRecord) => void;
}) {
  const imageUrl = useImageUrls(artifacts);
  // One card per pull request, from the latest worker that reported it.
  const reporters = new Map<string, ProjectWorkerView>();
  for (const worker of project.tasks.flatMap((task) => task.workers))
    if (worker.pullRequestUrl) reporters.set(worker.pullRequestUrl, worker);
  const pullRequests = [...reporters.values()];
  if (pullRequests.length === 0 && artifacts.length === 0) return null;
  const shown = artifacts.slice(0, Math.max(0, SHELF_SIZE - pullRequests.length));
  return (
    <section aria-label="Outputs" className="flex flex-col">
      <SectionHeader
        inset
        title="Outputs"
        action={shown.length < artifacts.length ? <ViewAll /> : undefined}
      />
      <ul className="grid grid-cols-cards gap-2 px-3 pt-1">
        {pullRequests.map((worker) => (
          <PullRequestCard key={worker.id} worker={worker} />
        ))}
        {shown.map((artifact) => {
          const KindIcon = ARTIFACT_KIND_META[artifact.kind].icon;
          const thumbnail = artifact.kind === 'image' ? imageUrl(artifact.id) : null;
          return (
            <OutputCard
              key={artifact.id}
              label={`Open ${artifact.title}`}
              icon={<KindIcon aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />}
              title={artifact.title}
              preview={preview(artifact)}
              thumbnail={thumbnail}
              onOpen={() => {
                onOpenArtifact(artifact);
              }}
            />
          );
        })}
      </ul>
    </section>
  );
}

function PullRequestCard({ worker }: { worker: ProjectWorkerView }) {
  const pr = useWorkerPullRequest(worker);
  if (!pr) return null;
  const kind = pr.state ? prKind({ ...pr, state: pr.state }) : undefined;
  const number = `#${String(pr.number)}`;
  // A PR known only by its link has no title until its chat reads it.
  const title = 'title' in pr && typeof pr.title === 'string' ? pr.title : '';
  const status = kind ? prKindLabel(kind) : 'Not checked yet';
  return (
    <OutputCard
      label={`Open pull request ${number}`}
      icon={
        <span className="flex shrink-0 text-muted">
          {kind ? (
            <PrStateIcon kind={kind} size={14} checks={pr.checks} plain />
          ) : (
            <GitPullRequest aria-hidden="true" className="size-icon-sm" />
          )}
        </span>
      }
      title={title || `Pull request ${number}`}
      preview={title && kind ? `${status} · ${number}` : status}
      onOpen={() => {
        void openExternal(pr.url);
      }}
    />
  );
}

/* One card for every kind of output, two lines tall: a mark and a name, then
   a line of what is in it; a picture leads with its thumbnail in place of the
   mark. The shared HoverCard is a fixed 320px wide and holds no controls, so
   the shelf has its own small card. */
function OutputCard({
  label,
  icon,
  title,
  preview,
  thumbnail,
  onOpen,
}: {
  label: string;
  icon: ReactNode;
  title: string;
  preview: string;
  thumbnail?: string | null;
  onOpen: () => void;
}) {
  return (
    <li className="min-w-0">
      <button
        type="button"
        aria-label={label}
        onClick={onOpen}
        className="flex size-full min-w-0 items-center gap-2 rounded-lg bg-elevated px-2.5 py-2 text-left transition-colors duration-150 ease-out hover:bg-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        {thumbnail && (
          <img src={thumbnail} alt="" className="size-8 shrink-0 rounded-sm object-cover" />
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            {!thumbnail && icon}
            <span className="truncate text-label text-primary">{title}</span>
          </span>
          <span className="truncate text-caption text-muted">{preview}</span>
        </span>
      </button>
    </li>
  );
}

function ViewAll() {
  const dispatch = useStoreDispatch();
  return (
    <button
      type="button"
      onClick={() => {
        dispatch({ type: 'OPEN_LIBRARY', tab: 'artifacts' });
      }}
      className="-my-1.5 inline-flex h-control-sm items-center rounded-sm text-label text-muted transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
    >
      View all
    </button>
  );
}

/* A document's first line of words, without its Markdown marks; anything
   else, or a document that opens on data, by its kind and size. */
function preview(artifact: ArtifactRecord): string {
  const line = artifact.previewText.split('\n').find((entry) => entry.trim()) ?? '';
  const words = line.replace(/^[#>*\-\s]+/, '').trim();
  if (artifact.kind === 'doc' && words && !/^[{[<]/.test(words)) return words;
  const size = artifact.sizeBytes > 0 ? ` · ${formatFileSize(artifact.sizeBytes)}` : '';
  const kind = artifact.ext ? artifact.ext.toUpperCase() : ARTIFACT_KIND_META[artifact.kind].label;
  return `${kind}${size}`;
}

/** Where the Library serves each image, once the bridge says where it listens. */
function useImageUrls(artifacts: readonly ArtifactRecord[]) {
  const [http, setHttp] = useState<Awaited<ReturnType<typeof loadBridgeHttpInfo>> | null>(null);
  const hasImage = artifacts.some((artifact) => artifact.kind === 'image');
  useEffect(() => {
    if (!hasImage) return;
    let current = true;
    loadBridgeHttpInfo().then(
      (info) => {
        if (current) setHttp(info);
      },
      // Without the bridge's address the card keeps its icon.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [hasImage]);
  return (id: string) => (http ? buildLibraryObjectUrl(http, id) : null);
}

import { useState } from 'react';
import type { ArtifactRecord, ProjectView } from '@droidex/protocol';
import { formatRelativeTime } from '../../lib/time';
import { Button } from '../../components/ui/Button';
import { HoverCard } from '../../components/ui/HoverCard';
import { Row } from '../../components/ui/Row';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { Tooltip } from '../../components/ui/Tooltip';
import { ARTIFACT_KIND_META, cleanMarkdownExcerpt } from '../library/libraryFormat';
import { useLibraryObjectUrl } from '../library/useLibrary';
import { outputSource, outputsBySource } from './projectOutputs';

/** How many outputs the Tasks home shows, the latest first. */
const LATEST_OUTPUTS = 4;

interface OutputsProps {
  project: ProjectView;
  artifacts: readonly ArtifactRecord[];
  onOpenArtifact: (artifact: ArtifactRecord) => void;
}

/* What the Project made for the user, under its tasks and listed like them:
   the latest few, and the rest on a page of the panel. Nothing made, no shelf. */
export function OutputsShelf({
  onShowAll,
  ...outputs
}: OutputsProps & {
  onShowAll: () => void;
}) {
  const { artifacts } = outputs;
  if (artifacts.length === 0) return null;
  return (
    <section aria-label="Outputs" className="flex flex-col">
      <SectionHeader
        inset
        title="Outputs"
        action={
          artifacts.length > LATEST_OUTPUTS && (
            <Button variant="ghost" size="sm" className="-my-1.5 -mr-2.5" onClick={onShowAll}>
              Show all {artifacts.length}
            </Button>
          )
        }
      />
      <OutputRows {...outputs} artifacts={artifacts.slice(0, LATEST_OUTPUTS)} />
    </section>
  );
}

/** Every output, under the task it came from. */
export function OutputsPage(outputs: OutputsProps) {
  return (
    <div data-testid="project-outputs" className="min-h-0 flex-1 overflow-y-auto pb-4 pl-2 pr-0.5">
      {outputsBySource(outputs.project, outputs.artifacts).map(({ key, source, artifacts }) => (
        <section key={key} aria-label={source}>
          <SectionHeader inset title={source} />
          <OutputRows {...outputs} artifacts={artifacts} />
        </section>
      ))}
    </div>
  );
}

function OutputRows({ project, artifacts, onOpenArtifact }: OutputsProps) {
  return (
    <ul className="flex flex-col">
      {artifacts.map((artifact) => {
        const KindIcon = ARTIFACT_KIND_META[artifact.kind].icon;
        return (
          <li key={artifact.id}>
            <Tooltip
              label={<OutputCard artifact={artifact} source={outputSource(project, artifact)} />}
              variant="card"
              placement="left-start"
              className="block min-w-0"
            >
              <Row
                icon={<KindIcon aria-hidden="true" className="size-icon-sm" />}
                label={artifact.title}
                meta={formatRelativeTime(artifact.updatedAt)}
                aria-label={`Open ${artifact.title}`}
                onClick={() => {
                  onOpenArtifact(artifact);
                }}
              />
            </Tooltip>
          </li>
        );
      })}
    </ul>
  );
}

/* A look at the output before opening it: the picture, or a document's first lines. */
function OutputCard({ artifact, source }: { artifact: ArtifactRecord; source: string }) {
  const objectUrl = useLibraryObjectUrl();
  const [failed, setFailed] = useState(false);
  const { icon: KindIcon } = ARTIFACT_KIND_META[artifact.kind];
  const picture = artifact.kind === 'image' && !failed ? objectUrl(artifact.id) : null;
  // A document often opens with its own title.
  const lines =
    artifact.kind === 'doc'
      ? cleanMarkdownExcerpt(artifact.previewText, 4).filter((line) => line !== artifact.title)
      : [];
  return (
    <HoverCard
      media={
        picture && (
          <img
            src={picture}
            alt=""
            onError={() => {
              setFailed(true);
            }}
            className="aspect-video w-full bg-elevated object-cover object-top"
          />
        )
      }
      icon={<KindIcon aria-hidden="true" className="size-icon-sm shrink-0" />}
      context={source}
      title={artifact.title}
      description={lines.length > 0 ? lines.join(' ') : undefined}
    />
  );
}

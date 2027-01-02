import { useMemo, useRef, useState, type RefObject } from 'react';
import { Paperclip, Plus } from '@droidex/icons';
import type { SkillInfo } from '@droidex/protocol';
import {
  ARTIFACT_KIND_META,
  formatRelativeTime,
  listedKind,
} from '../../../features/library/libraryFormat';
import { useLibrary } from '../../../features/library/useLibrary';
import { pickFiles } from '../../../lib/desktop';
import { AddList, type AddGroup } from '../../composer/AddList';
import { catalogRows } from '../../composer/AddPicker';
import type { ComposerHandle } from '../../composer/ComposerEditor';
import { Button } from '../../ui/Button';
import { Popover } from '../../ui/Popover';
import { Tooltip } from '../../ui/Tooltip';
import { addFromLibrary, addPaths, useAddFiles } from './draft';

/** The plus beside what you write: photos and files, or something from your library. */
export function AddToMessage({
  draftId,
  frame,
  field,
  teammates,
  onTeammate,
}: {
  draftId: string;
  /** The menu opens against it, as wide as it is. */
  frame: RefObject<HTMLElement | null>;
  /** Where you go on writing afterwards. */
  field: RefObject<ComposerHandle | null>;
  teammates: SkillInfo[];
  onTeammate: (teammate: SkillInfo) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  /** The menu's width while it is open. */
  const [width, setWidth] = useState<number | null>(null);
  const close = () => {
    setWidth(null);
    field.current?.focus();
  };
  return (
    <>
      <Tooltip label="Add files or from your library" disabled={width !== null}>
        <Button
          ref={button}
          shape="round"
          icon={Plus}
          aria-label="Add files or from your library"
          aria-haspopup="dialog"
          aria-expanded={width !== null}
          aria-pressed={width !== null}
          onClick={() => {
            if (width === null) setWidth(frame.current?.offsetWidth ?? 0);
            else close();
          }}
        />
      </Tooltip>
      <Popover
        open={width !== null}
        onClose={close}
        anchorRef={button}
        alignRef={frame}
        label="Add to your message"
        placement="top-start"
        width={width ?? undefined}
      >
        <Choices draftId={draftId} teammates={teammates} onTeammate={onTeammate} close={close} />
      </Popover>
    </>
  );
}

/** Read only while the menu is open. */
function Choices({
  draftId,
  teammates,
  onTeammate,
  close,
}: {
  draftId: string;
  teammates: SkillInfo[];
  onTeammate: (teammate: SkillInfo) => void;
  close: () => void;
}) {
  const { snapshot, loading, error } = useLibrary();
  const addFiles = useAddFiles(draftId);
  const artifacts = snapshot?.artifacts;
  const groups = useMemo<AddGroup[]>(
    () => [
      {
        label: 'Add',
        rows: [
          {
            key: 'files',
            name: 'Photos and files',
            description: 'From your computer',
            icon: Paperclip,
            run: () => {
              void pickFiles().then(({ paths, files }) => {
                addPaths(draftId, paths);
                addFiles(files);
              });
            },
          },
        ],
      },
      { label: 'Teammates', rows: catalogRows(teammates, onTeammate) },
      {
        label: 'Library',
        rows: (artifacts ?? [])
          .filter(({ archived }) => !archived)
          .map((artifact) => {
            const { icon, label } = ARTIFACT_KIND_META[listedKind(artifact)];
            return {
              key: artifact.id,
              name: artifact.title,
              // Worked out for the rows on show only: a library can hold thousands.
              get description() {
                return `${label} · ${formatRelativeTime(artifact.updatedAt)}`;
              },
              search: `${artifact.title} ${label} ${artifact.projectTitle ?? ''} ${artifact.threadTitle ?? ''}`,
              icon,
              run: () => {
                void addFromLibrary(draftId, artifact.id);
              },
            };
          }),
      },
    ],
    [addFiles, artifacts, draftId, teammates, onTeammate],
  );
  let note: string | undefined;
  if (artifacts?.length === 0) note = 'What agents make for you lands in your library.';
  if (!artifacts && loading) note = 'Loading your library…';
  if (!artifacts && error) note = 'Your library didn’t load. Open this again to retry.';
  return <AddList groups={groups} placeholder="Search your library" note={note} close={close} />;
}

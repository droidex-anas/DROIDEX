import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { FolderOpen } from '@droidex/icons';
import { attachmentDisplayName } from '../../lib/fileKind';
import type { OpenedFiles } from '../../lib/openedFiles';
import { AgentPaneExpand } from '../agents/AgentPaneExpand';
import { useOpenedImageName } from '../composer/useAttachmentDisplayName';
import { PanelHeader } from '../ui/PanelHeader';
import { WorkspaceHeaderButton } from '../WorkspaceHeaderButton';
import { AttachedFileBody, revealAttachedFile, useAttachedFile } from './AttachedFile';
import { FileMark } from './FileMark';
import { ImageStage } from './ImageStage';

interface PaneFrame {
  expand: ReactNode;
  onRename: (name: string) => void;
}

/** A file or pictures opened from the chat, in a tab beside it. */
export function FilePane({
  opened,
  expanded,
  onToggleExpanded,
  onRename,
}: {
  opened: OpenedFiles;
  expanded: boolean;
  onToggleExpanded: () => void;
  onRename: (name: string) => void;
}) {
  const frame: PaneFrame = {
    expand: <AgentPaneExpand expanded={expanded} onToggle={onToggleExpanded} />,
    onRename,
  };
  return opened.kind === 'file' ? (
    <DocumentPane key={opened.opening} path={opened.path} name={opened.name} {...frame} />
  ) : (
    <PicturePane key={opened.opening} opened={opened} {...frame} />
  );
}

function DocumentPane({
  path,
  name,
  expand,
  onRename,
}: { path: string; name: string } & PaneFrame) {
  const { loaded, meta } = useAttachedFile(path);
  return (
    <Pane
      name={name}
      markName={attachmentDisplayName(path)}
      meta={meta}
      onRename={onRename}
      actions={
        <>
          <WorkspaceHeaderButton
            label="Show in folder"
            icon={FolderOpen}
            onClick={() => {
              revealAttachedFile(path);
            }}
          />
          {expand}
        </>
      }
    >
      <AttachedFileBody loaded={loaded} path={path} name={name} />
    </Pane>
  );
}

function PicturePane({
  opened,
  expand,
  onRename,
}: { opened: Extract<OpenedFiles, { kind: 'images' }> } & PaneFrame) {
  const { images, opening } = opened;
  const [index, setIndex] = useState(opened.index);
  const name = useOpenedImageName(images[index]);
  return (
    <Pane name={name} markName="picture.png" onRename={onRename} actions={expand}>
      <ImageStage
        src={images[index].src}
        label={name}
        opening={opening}
        pages={{ srcs: images.map((image) => image.src), index, onShow: setIndex }}
      />
    </Pane>
  );
}

function Pane({
  name,
  markName,
  meta,
  actions,
  onRename,
  children,
}: {
  name: string;
  markName: string;
  meta?: string;
  actions: ReactNode;
  onRename: (name: string) => void;
  children: ReactNode;
}) {
  const rename = useEffectEvent(onRename);
  useEffect(() => {
    rename(name);
  }, [name]);
  return (
    <section aria-label={name} className="flex h-full min-h-0 flex-col bg-bg">
      <PanelHeader
        leading={<FileMark name={markName} className="size-icon-md" />}
        title={
          <>
            <span title={name}>{name}</span>
            {meta && <span className="ml-2 text-caption text-muted">{meta}</span>}
          </>
        }
      >
        {actions}
      </PanelHeader>
      <div className="min-h-0 flex-1 overflow-hidden">{children}</div>
    </section>
  );
}

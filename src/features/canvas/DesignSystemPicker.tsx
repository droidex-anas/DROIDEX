// The design system a canvas's next requests are pinned to (spec §9), as a chip
// in the composer's quiet row. The chip opens the shown kit's document where
// the chat has a canvas area, and the picker where there is no document to
// show; its chevron opens the picker everywhere. A chosen kit clears to Auto.

import { useCallback, useRef, useState } from 'react';
import { ChevronDown, X, Palette } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { Popover } from '../../components/ui/Popover';
import { Tooltip } from '../../components/ui/Tooltip';
import { cn } from '../../components/ui/cn';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { pathFileName } from '../../lib/pathDisplay';
import { repositoryRootCwd } from '../../lib/workspaces';
import { canvasClient } from './canvasClient';
import { lacksCanvasTools } from './canvasState';
import {
  AUTO_DESIGN_SYSTEM,
  chooseDesignSystem,
  NEW_CANVAS_KEY,
  useDesignSystemChoice,
  type DesignSystemChoice,
} from './designSystemChoices';
import { choiceOf, shownKit } from './designSystemPickerRows';
import { DesignSystemPickerPanel, PICKER_WIDTH_PX } from './DesignSystemPickerPanel';
import { useFramePins } from './framePins';
import { KitThumbnail } from './KitThumbnail';
import type { FromProject } from './NewDesignSystemMenu';
import { NewDesignSystemDialog } from './NewDesignSystemDialog';
import { useOpenCanvasPane } from './openCanvasPane';
import type { PreviewMode } from './PreviewModeToggle';
import type { DesignSystemSource, DesignSystemSummary } from '@droidex/protocol';
import { useKitList } from './useKitList';

const FROM_PROJECT_PROMPT = 'Create a design system from this project.';

/** `value` null runs under the pinned frames' kit, else Auto. */
export function CanvasDesignSystem({
  canvasKey,
  appSessionId,
}: {
  canvasKey: string;
  appSessionId: string | null;
}) {
  const value = useDesignSystemChoice(canvasKey);
  const pins = useFramePins(appSessionId);
  const openCanvasPane = useOpenCanvasPane();
  const { list, reread, retry } = useKitList();
  const [open, setOpen] = useState(false);
  const [composing, setComposing] = useState<{
    kind: DesignSystemSource['kind'];
    mode: PreviewMode;
  } | null>(null);
  const openDialog = useRef(composing);
  openDialog.current = composing;
  const chipRef = useRef<HTMLDivElement>(null);
  // Either the name or the chevron opened the picker; that one takes focus back.
  const openerRef = useRef<HTMLButtonElement | null>(null);
  const close = useCallback(() => {
    setOpen(false);
  }, []);
  const fromProject = useFromProject(appSessionId, close);

  const systems = list.status === 'listed' ? list.systems : null;
  const shown = shownKit(pins, value, systems);
  const listed = systems?.find((kit) => kit.id === shown.ref.id) ?? null;
  // A deleted kit stays chosen until the user picks or removes it; its requests
  // reach the agent as unavailable rather than quietly running under another.
  const isUnavailable = systems !== null && listed === null;
  const openDocument =
    appSessionId !== null && canvasKey !== NEW_CANVAS_KEY
      ? (id: string) => {
          openCanvasPane({ appSessionId, canvasId: canvasKey, designSystem: { id } });
        }
      : null;
  const documentKit = openDocument && listed && listed.kind !== 'auto' ? listed : null;
  const chosenKit = value && value.ref.id !== AUTO_DESIGN_SYSTEM.ref.id ? value : null;

  const togglePicker = (opener: HTMLButtonElement) => {
    openerRef.current = opener;
    if (!open) reread();
    setOpen(!open);
  };

  const create = async (mutationId: string, name: string, source: DesignSystemSource) => {
    if (!composing) return;
    const saved = await canvasClient.designSystems.import(mutationId, name, source);
    reread();
    // Closed while it was created: the kit is saved, but no longer asked for here.
    if (openDialog.current !== composing) return;
    chooseDesignSystem(canvasKey, { ref: { ...saved.ref, mode: composing.mode }, name });
    setComposing(null);
    openDocument?.(saved.ref.id);
  };

  return (
    // Grows from nothing into the row's spare room, so the name truncates
    // before the model's, and never narrower than its icon and buttons.
    <div
      ref={chipRef}
      className={cn(
        'flex h-control-sm max-w-fit grow basis-0 items-center rounded-md',
        chosenKit ? 'min-w-28 bg-active/60' : 'min-w-14',
      )}
    >
      <button
        type="button"
        aria-haspopup={documentKit ? undefined : 'dialog'}
        aria-expanded={documentKit ? undefined : open}
        aria-label={
          documentKit
            ? `Design system: ${shown.name}. Open its document`
            : `Design system: ${shown.name}${isUnavailable ? ', unavailable' : ''}. Change it`
        }
        title={
          isUnavailable
            ? `${shown.name} is no longer saved. Pick another design system.`
            : undefined
        }
        onClick={(event) => {
          if (documentKit) openDocument?.(documentKit.id);
          else togglePicker(event.currentTarget);
        }}
        className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 overflow-hidden rounded-md pl-2 pr-1.5 text-muted transition-colors hover:bg-active/60 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <ChipName shown={shown} listed={listed} isUnavailable={isUnavailable} />
      </button>
      {chosenKit && (
        <Tooltip label="Use Auto">
          <Button
            variant="ghost"
            size="sm"
            icon={<X aria-hidden className="size-3" strokeWidth={2.5} />}
            aria-label={`Remove ${chosenKit.name} and use Auto`}
            onClick={() => {
              // Auto itself, not no choice, which would run under a pinned frame's kit.
              chooseDesignSystem(canvasKey, AUTO_DESIGN_SYSTEM);
            }}
          />
        </Tooltip>
      )}
      <Tooltip label="Change design system">
        <Button
          variant="ghost"
          size="sm"
          icon={<ChevronDown aria-hidden className="size-3" />}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label="Change design system"
          onClick={(event) => {
            togglePicker(event.currentTarget);
          }}
        />
      </Tooltip>
      <Popover
        open={open}
        onClose={close}
        anchorRef={openerRef}
        alignRef={chipRef}
        placement="bottom-start"
        width={PICKER_WIDTH_PX}
        label="Design system"
      >
        <DesignSystemPickerPanel
          list={list}
          onRetry={retry}
          current={shown.ref}
          onPick={(kit, mode) => {
            close();
            chooseDesignSystem(canvasKey, choiceOf(kit, mode));
          }}
          onOpen={
            openDocument &&
            ((kit) => {
              close();
              openDocument(kit.id);
            })
          }
          onCompose={(kind, mode) => {
            close();
            setComposing({ kind, mode });
          }}
          fromProject={fromProject}
        />
      </Popover>
      {composing && (
        <NewDesignSystemDialog
          key={composing.kind}
          kind={composing.kind}
          onCreate={create}
          onClose={() => {
            setComposing(null);
          }}
        />
      )}
    </div>
  );
}

function ChipName({
  shown,
  listed,
  isUnavailable,
}: {
  shown: DesignSystemChoice;
  listed: DesignSystemSummary | null;
  isUnavailable: boolean;
}) {
  return (
    <>
      {listed && listed.kind !== 'auto' ? (
        <KitThumbnail kit={listed} mode={shown.ref.mode} size="chip" />
      ) : (
        <Palette aria-hidden className="size-icon-sm shrink-0" />
      )}
      <span className="max-w-40 truncate">{shown.name}</span>
      {isUnavailable && <span className="truncate text-warning">· unavailable</span>}
    </>
  );
}

/** Puts the §12 sentence in the chat's composer, where its agent can read the project folder. */
function useFromProject(appSessionId: string | null, close: () => void): FromProject | null {
  const dispatch = useStoreDispatch();
  // The repository, as the sidebar names it, even when the chat runs in one of its worktrees.
  const projectRoot = useStoreSelector((state) => {
    const session = appSessionId === null ? undefined : state.sessions[appSessionId];
    if (!session || lacksCanvasTools(session) || session.workspaceKind === 'none') return null;
    return repositoryRootCwd(session.cwd);
  });
  if (appSessionId === null || projectRoot === null) return null;
  return {
    folderName: pathFileName(projectRoot),
    onSelect: () => {
      close();
      dispatch({ type: 'SEED_COMPOSER', appSessionId, text: FROM_PROJECT_PROMPT });
    },
  };
}

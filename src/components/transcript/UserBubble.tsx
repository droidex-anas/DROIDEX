import { Fragment, lazy, useContext, useMemo, type ComponentType, type ReactNode } from 'react';
import { Component, SideChat, Frame, MousePointer, PenLine } from '@droidex/icons';
import type { BrowserTranscriptReference, TranscriptEvent } from '@droidex/protocol';
import { CatalogRowIcon } from '../composer/CatalogRowIcon';
import { FileCard } from '../composer/FileCard';
import { QuoteProse } from '../QuoteProse';
import { PastedTextChip } from '../composer/PastedTextChip';
import { ImageStrip } from '../media/ImageStrip';
import { withVisualsNamed } from '../../lib/appBlocks';
import { partitionImagePaths } from '../../lib/localImage';
import { promptDisplayParts, skillLabel, VISUALIZE_SKILL } from '../../lib/composePrompt';
import { groupByCanvas } from '../../features/library/groupByCanvas';
import { promptContents, promptCopyText } from '../../lib/promptContents';
import { userMessageAttachments } from '../../lib/promptMentions';
import { LazyBoundary } from '../ui/LazyBoundary';
import { VisualizeIcon } from '../icons/VisualizeIcon';
import { Markdown } from '../Markdown';
import { InvokedSkills, useKnownSkills } from './KnownSkills';
import { useProseWorkspaceRoot } from './ProseFileLink';
import { MessageBubble } from './messageBubble';
import { SpokenMark } from './primitives';
import { ReportClamp } from './ReportClamp';
import { PromptActions } from './ResponseActions';
import { ClampedBlock } from './ClampedBlock';
import { TaggedWords } from './TeammateMention';
import { named } from '../../lib/lazyNamed';

const ImageAttachmentChip = lazy(
  named(() => import('../media/ImageAttachmentChip'), 'ImageAttachmentChip'),
);

const ChatArtifactCard = lazy(
  named(() => import('../../features/library/ChatArtifactCard'), 'ChatArtifactCard'),
);

function BrowserReferenceChip({ reference }: { reference: BrowserTranscriptReference }) {
  const Icon = reference.kind === 'element' ? MousePointer : PenLine;
  return (
    <span
      title={
        reference.selector
          ? `${reference.selector}\n${reference.url ?? ''}`
          : (reference.url ?? `Design reference: ${reference.label}`)
      }
      className="flex min-w-0 items-center gap-2 rounded-md bg-accent/15 px-2 py-1 text-label text-primary"
    >
      {reference.imageDataUrl ? (
        <img
          src={reference.imageDataUrl}
          alt={reference.label}
          className="h-5 max-w-12 rounded-xs object-cover"
        />
      ) : (
        <Icon className="size-icon-sm shrink-0 text-accent" />
      )}
      <span className="max-w-40 truncate">@{reference.label}</span>
    </span>
  );
}

function PromptChip({
  icon: Icon,
  mark,
  label,
  title,
  className = '',
}: {
  icon?: ComponentType<{ className?: string }>;
  mark?: ReactNode;
  label: string;
  title?: string;
  className?: string;
}) {
  return (
    <span
      title={title ?? label}
      className={`inline-flex items-center gap-2 font-medium text-skill ${className}`}
    >
      {Icon ? <Icon className="size-icon-md shrink-0" /> : mark}
      {label}
    </span>
  );
}

function ClampedPrompt({
  source,
  teammates,
  chips,
}: {
  source: string;
  teammates: readonly string[];
  chips: ReactNode;
}) {
  const Bubble = useContext(MessageBubble);
  return (
    <ClampedBlock
      lines={16}
      fade={Bubble ? 'bot-accent-fade' : 'from-elevated via-elevated/90'}
      contentClassName={
        chips
          ? // The first paragraph runs inline after the chips, as it does in the
            // composer draft, so a short prompt shares their line.
            'flow-root [&>.md-shell>p:first-child]:inline [&>.md-shell]:inline'
          : 'flow-root'
      }
    >
      {chips}
      <TaggedWords text={source} teammates={teammates} />
    </ClampedBlock>
  );
}

function QuotedText({ text }: { text: string }) {
  return (
    <>
      <span className="sr-only">Quoted</span>
      <ReportClamp id={text}>
        <QuoteProse text={withVisualsNamed(text)} />
      </ReportClamp>
    </>
  );
}

const BUBBLE = 'min-w-0 max-w-full rounded-lg bg-prompt-bubble px-4 py-2.5 text-prose text-primary';

export function UserBubble({
  event,
  onSendNow,
  onWithdraw,
}: {
  event: Pick<
    TranscriptEvent,
    | 'text'
    | 'skills'
    | 'files'
    | 'browserRefs'
    | 'spoken'
    | 'sideChatReplies'
    | 'canvasFrames'
    | 'canvasComponents'
  > & {
    ts?: number;
  };
  // Set on a steer the model has not taken in yet.
  onSendNow?: () => void;
  onWithdraw?: (() => void) | undefined;
}) {
  const Bubble = useContext(MessageBubble);
  const workspaceRoot = useProseWorkspaceRoot();
  const browserRefs = event.browserRefs ?? [];
  // A replayed message has no files metadata, only the composed text it was sent
  // as, so attachments are recovered from its trailing @mention block.
  const message = userMessageAttachments(event.text, event.files);
  const contents = promptContents(message.text);
  const known = useKnownSkills();
  const display = promptDisplayParts(contents.text, event.skills, known?.leading);
  const invoked = useMemo(
    () => new Set([VISUALIZE_SKILL.name, ...(event.skills ?? known?.skills ?? [])]),
    [event.skills, known],
  );
  const quotes = contents.pastedTexts.filter((pasted) => pasted.quoted);
  const pastes = contents.pastedTexts.filter((pasted) => !pasted.quoted);
  const copyText = promptCopyText(contents);
  const { images, files } = partitionImagePaths(message.files);
  const tiledImages = images.length === 1 ? images : [];
  const hasTiles =
    browserRefs.length + contents.artifacts.length + tiledImages.length + files.length > 0;

  const replyCount = event.sideChatReplies?.length ?? 0;
  const frames = event.canvasFrames ?? [];
  const components = event.canvasComponents ?? [];
  const hasChips =
    display.skills.length > 0 ||
    display.visualize ||
    display.tools.length > 0 ||
    replyCount > 0 ||
    frames.length > 0 ||
    components.length > 0;
  const hasPrompt = Boolean(display.text) || hasChips;
  // The pending preview of a first message has no ts, and no actions yet; a
  // pending steer has actions but no time, even when it is only files.
  const isPendingSteer = Boolean(onSendNow ?? onWithdraw);
  const hasActions = isPendingSteer || (Boolean(copyText) && event.ts !== undefined);
  const chips = hasChips ? (
    // Top-aligned because the icon, not the label, would set the row's baseline.
    <span
      className={`inline-flex flex-wrap items-center gap-x-2 align-top${display.text ? ' mr-2' : ''}`}
    >
      {replyCount > 0 && (
        <PromptChip
          icon={SideChat}
          label={replyCount === 1 ? '1 message' : `${String(replyCount)} messages`}
          title="Answers attached from the side chat"
          className="tabular-nums"
        />
      )}
      {frames.map((name, index) => (
        <PromptChip key={`frame:${String(index)}`} icon={Frame} label={name} title="Canvas frame" />
      ))}
      {components.map((label, index) => (
        <PromptChip
          key={`component:${String(index)}`}
          icon={Component}
          label={label}
          title="Kit component"
        />
      ))}
      {display.visualize && <PromptChip icon={VisualizeIcon} label="Visualize" />}
      {display.tools.map((tool) => (
        <PromptChip
          key={tool.filePath}
          mark={<CatalogRowIcon item={tool} className="size-icon-md shrink-0" />}
          label={tool.name}
        />
      ))}
      {display.skills.map((skill) => (
        <PromptChip key={skill} label={skillLabel(skill)} title={`Skill: ${skill}`} />
      ))}
    </span>
  ) : null;
  const prompt = display.text ? (
    <InvokedSkills value={invoked}>
      <ClampedPrompt source={display.text} teammates={display.teammates} chips={chips} />
    </InvokedSkills>
  ) : (
    chips
  );
  return (
    <div className="group/msg flex flex-col items-end gap-2">
      {event.spoken && <SpokenMark />}
      {images.length > 1 && <ImageStrip images={images} className="max-w-bubble" />}
      {hasTiles && (
        <div className="flex max-w-bubble flex-wrap items-center justify-end gap-2">
          {browserRefs.map((reference) => (
            <BrowserReferenceChip key={`${reference.kind}:${reference.id}`} reference={reference} />
          ))}
          {groupByCanvas(contents.artifacts, (artifact) => artifact.canvasId).map((group) => (
            <LazyBoundary
              key={group[0].id}
              loading={<span className="h-28 w-32 shrink-0 rounded-lg bg-text/5" />}
            >
              <ChatArtifactCard items={group} />
            </LazyBoundary>
          ))}
          {tiledImages.map((path) => (
            <LazyBoundary
              key={path}
              loading={<span className="h-28 w-32 shrink-0 rounded-lg bg-text/5" />}
            >
              <ImageAttachmentChip path={path} />
            </LazyBoundary>
          ))}
          {files.map((path) => (
            <FileCard key={path} path={path} workspaceRoot={workspaceRoot} />
          ))}
        </div>
      )}
      {(hasPrompt || contents.pastedTexts.length > 0 || hasActions) && (
        <div className="relative flex min-w-0 max-w-bubble flex-col items-end gap-2">
          {quotes.map(({ text, reply }, index) =>
            reply && !Bubble ? (
              <div key={index} className={`flex flex-col gap-2 ${BUBBLE}`}>
                <div className="-mx-1.5 rounded-md bg-text/5 px-2.5 py-1.5">
                  <QuotedText text={text} />
                </div>
                <Markdown authored>{reply}</Markdown>
              </div>
            ) : (
              <Fragment key={index}>
                <div className="max-w-full rounded-lg bg-surface px-3 py-2">
                  <QuotedText text={text} />
                </div>
                {reply && Bubble && (
                  <Bubble from="you">
                    <Markdown authored>{reply}</Markdown>
                  </Bubble>
                )}
              </Fragment>
            ),
          )}
          {pastes.length > 0 && (
            <div className="flex max-w-full flex-wrap justify-end gap-2">
              {pastes.map(({ text }, index) => (
                <PastedTextChip key={index} text={text} />
              ))}
            </div>
          )}
          {hasPrompt &&
            (Bubble ? (
              <Bubble from="you">{prompt}</Bubble>
            ) : (
              <div className={BUBBLE}>{prompt}</div>
            ))}
          {hasActions ? (
            <PromptActions
              text={copyText}
              beside={Bubble !== null}
              ts={event.ts}
              onSendNow={onSendNow}
              onWithdraw={onWithdraw}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}

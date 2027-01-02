import { useContext, type ReactNode } from 'react';
import { fileImageReference, isImageFilePath } from '../../lib/localImage';
import { userMessageAttachments } from '../../lib/promptMentions';
import { BotAvatar } from '../bots/BotAvatar';
import { useBotStatus } from '../bots/botStatus';
import { BubbleShell } from '../bots/chat/BotBubble';
import { FileCard } from '../composer/FileCard';
import { ImageStrip } from '../media/ImageStrip';
import { MessageBody } from '../MessageBody';
import { ClampedBlock } from './ClampedBlock';
import { MessageBubble } from './messageBubble';
import { useProseWorkspaceRoot } from './ProseFileLink';

/** What the user's Bot wrote to this chat, or opened it with, as a text it sent. */
export function BotText({ text, onOpen }: { text: string; onOpen?: () => void }) {
  const { look, name } = useBotStatus();
  return (
    <SentText
      face={<BotAvatar look={look} mood="idle" size={28} followPointer={false} />}
      name={name}
      text={text}
      onOpen={onOpen}
    />
  );
}

/** A text from the Bot or a teammate, under its name and with the pictures it passed on. */
export function SentText({
  face,
  name,
  text,
  onOpen,
  beside,
}: {
  face: ReactNode;
  name: string;
  text: string;
  /** Where it comes from. */
  onOpen?: () => void;
  /** What you can do with it. */
  beside?: ReactNode;
}) {
  const workspaceRoot = useProseWorkspaceRoot();
  // Where both sides write in bubbles, faces stand in the column's margin.
  const messaging = useContext(MessageBubble) !== null;
  const message = userMessageAttachments(text, undefined);
  const images = message.files.filter(isImageFilePath).map(fileImageReference);
  const files = message.files.filter((path) => !isImageFilePath(path));
  const from = 'max-w-full truncate pl-3.5 text-caption text-muted';
  return (
    <div data-bot-rests className={`flex items-end gap-3 ${messaging ? '-ml-10' : ''}`}>
      {face}
      <div className="flex min-w-0 max-w-bubble flex-col items-start gap-1">
        {onOpen ? (
          <button
            type="button"
            onClick={onOpen}
            className={`${from} transition-colors duration-quick ease-out hover:text-primary`}
          >
            {name}
          </button>
        ) : (
          <span className={from}>{name}</span>
        )}
        <BubbleShell
          from="bot"
          first
          last
          arriving={false}
          className="bot-prose flex max-w-full flex-col gap-2 p-2 text-prose"
        >
          {message.text && (
            <div className="px-1.5">
              <ClampedBlock lines={16} fade="from-elevated via-elevated/90">
                <MessageBody text={message.text} live={false} />
              </ClampedBlock>
            </div>
          )}
          <ImageStrip images={images} />
          {files.map((path) => (
            <FileCard key={path} path={path} workspaceRoot={workspaceRoot} />
          ))}
          {beside}
        </BubbleShell>
      </div>
    </div>
  );
}

import { useRef, useState } from 'react';
import type { BotSnapshot } from '@droidex/protocol';
import { nameOf } from '../components/bots/botView';
import { attempt } from '../components/bots/chat/act';
import { BotTextBubble, BubbleRow, TextBubble } from '../components/bots/chat/BotBubble';
import { BotLinks } from '../components/bots/chat/BotLinks';
import { read, useBotUi } from '../components/bots/chat/botUi';
import { ChoiceBlock } from '../components/bots/chat/ChoiceBlock';
import { DOING_LABEL, DoingBubble } from '../components/bots/chat/DoingBubble';
import { Held, isHeld } from '../components/bots/chat/Held';
import { JobCard } from '../components/bots/chat/JobCard';
import { MessageField } from '../components/bots/chat/MessageField';
import { ReadingSheet } from '../components/bots/chat/ReadingSheet';
import { NotDelivered, Receipt } from '../components/bots/chat/Receipt';
import type { Doing } from '../components/bots/chat/doing';
import type { YourMessage } from '../components/bots/chat/thread';
import type { ComposerHandle } from '../components/composer/ComposerEditor';
import { BotText } from '../components/transcript/BotText';
import { Button } from '../components/ui/Button';
import { bot } from '../features/bot/bot';
import { LONG_REPLY, QUESTION } from './sampleBot';
import { Section, Specimen } from './Specimen';

const AT = Date.now();
const SENT: YourMessage = {
  kind: 'user',
  id: 'kit-sent',
  at: AT,
  text: 'Ship it tonight.',
  delivery: 'queued',
};
const LINKED = `The [login fix](droidex:job/c_login) is ready. It runs in \`refresh.ts\` now:

- a minute before the token expires
- once, however many tabs are open`;

export function ChatPage({ snapshot }: { snapshot: BotSnapshot }) {
  return (
    <>
      <Section
        title="Texts"
        description="As in Messages: a run joins up, and its last text has the tail. Hover for the time, double-click the Bot’s to react."
      >
        <Specimen name="BotTextBubble, TextBubble" from="bots/chat/BotBubble.tsx">
          <Texts />
        </Specimen>
        <Specimen name="BotLinks" from="bots/chat/BotLinks.tsx">
          <BotLinks chat={undefined}>
            <BotTextBubble text={LINKED} first last arriving={false} />
          </BotLinks>
        </Specimen>
        <Specimen
          name="ReadingSheet"
          from="bots/chat/ReadingSheet.tsx, from the button beside a text"
        >
          <OpenedText name={nameOf(snapshot)} />
        </Specimen>
        <Specimen name="DoingBubble" from="bots/chat/DoingBubble.tsx">
          <ul className="flex flex-wrap gap-6">
            {(Object.keys(DOING_LABEL) as Doing[]).map((doing) => (
              <li key={doing} className="flex flex-col items-start gap-2">
                <DoingBubble doing={doing} first />
                <span className="text-caption text-muted">{DOING_LABEL[doing]}</span>
              </li>
            ))}
          </ul>
        </Specimen>
        <Specimen name="Receipt, NotDelivered" from="bots/chat/Receipt.tsx">
          <Receipts />
        </Specimen>
        <Specimen name="BotText" from="transcript/BotText.tsx, in any other chat" wide>
          <BotText
            name={nameOf(snapshot)}
            text="Passing this on: the release is on hold until Monday morning. Can you park the changelog until then?"
          />
        </Specimen>
      </Section>
      <Section title="Asking and working">
        <Specimen name="ChoiceBlock" from="bots/chat/ChoiceBlock.tsx">
          <Question />
        </Specimen>
        <Specimen name="JobCard" from="bots/chat/JobCard.tsx">
          {snapshot.activity.map((job) => (
            <JobCard key={job.commitmentId} job={job} snapshot={snapshot} />
          ))}
        </Specimen>
      </Section>
      <Section title="Writing">
        <Specimen name="MessageField" from="bots/chat/MessageField.tsx">
          <Field name={nameOf(snapshot)} />
        </Specimen>
        <Specimen name="Held" from="bots/chat/Held.tsx">
          {isHeld(snapshot) ? (
            <Held snapshot={snapshot} holdsPage={false} />
          ) : (
            <Button
              onClick={() => {
                void attempt(bot.pause());
              }}
            >
              Pause its work
            </Button>
          )}
        </Specimen>
      </Section>
    </>
  );
}

function Texts() {
  const [reaction, setReaction] = useState<string | undefined>('❤️');
  return (
    <div className="flex flex-col gap-1">
      <BubbleRow id="kit-1" at={AT} from="you">
        <TextBubble text="Morning! Anything on fire?" first last={false} arriving={false} />
      </BubbleRow>
      <BubbleRow id="kit-2" at={AT} from="you">
        <TextBubble text="I have ten minutes." first={false} last arriving={false} />
      </BubbleRow>
      <BubbleRow
        id="kit-3"
        at={AT}
        from="bot"
        reaction={reaction}
        tools={{
          react: {
            current: reaction,
            onReact: (next) => {
              setReaction(next ?? undefined);
            },
          },
        }}
      >
        <BotTextBubble
          text="Nothing on fire. Two small things for you."
          first
          last={false}
          arriving={false}
        />
      </BubbleRow>
      <BubbleRow id="kit-4" at={AT} from="bot">
        <BotTextBubble text="Want the quick one first?" first={false} last arriving={false} />
      </BubbleRow>
    </div>
  );
}

/** Its pane is the chat's: the thread, the sheet over it and the field in front. */
function OpenedText({ name }: { name: string }) {
  const message = { kind: 'bot', id: 'kit-long', at: AT, text: LONG_REPLY, segment: '' } as const;
  return (
    <div className="bot-pane relative aspect-square overflow-hidden rounded-lg">
      <div className="bot-measure col-start-1 row-start-1 min-h-0 overflow-y-auto py-4">
        <BubbleRow
          id={message.id}
          at={AT}
          from="bot"
          tools={{
            onOpen: () => {
              read({ text: LONG_REPLY, message });
            },
          }}
        >
          <BotTextBubble text={LONG_REPLY} first last arriving={false} />
        </BubbleRow>
      </div>
      <ReadingSheet />
      <div className="bot-measure relative z-20 col-start-1 row-start-2 pb-4">
        <Field name={name} />
      </div>
    </div>
  );
}

function Receipts() {
  return (
    <div className="flex flex-col items-end">
      <TextBubble text={SENT.text} first last arriving={false} />
      <Receipt message={SENT} />
      <Receipt message={{ ...SENT, id: 'kit-read', delivery: 'delivered' }} />
      <NotDelivered message={{ ...SENT, delivery: 'failed' }} />
    </div>
  );
}

/** Answer it, and it keeps your answer, as in the chat. */
function Question() {
  const { settled } = useBotUi();
  const decision = settled.find(({ id }) => id === QUESTION.id) ?? QUESTION;
  if (decision.subject.kind !== 'user-choice') return null;
  return (
    <ChoiceBlock
      decision={decision}
      subject={decision.subject}
      answering={false}
      first
      last
      arriving={false}
    />
  );
}

function Field({ name }: { name: string }) {
  const field = useRef<ComposerHandle>(null);
  return (
    <MessageField
      draftId="kit"
      label={`Message ${name}`}
      placeholder={`Message ${name}`}
      field={field}
      onSend={() => Promise.resolve(true)}
    />
  );
}

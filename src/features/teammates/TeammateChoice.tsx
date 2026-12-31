import { useState } from 'react';
import { Plus } from '@droidex/icons';
import type { BotLook, Teammate } from '@droidex/protocol';
import { BotAvatar } from '../../components/bots/BotAvatar';
import { reactBot } from '../../components/bots/botReactions';
import { plushArt } from '../../components/bots/plush/plushArt';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { changeTeammate, useOfferedTeammates } from './client';
import { TeammateDialog } from './TeammateDialog';
import { useWriteTo } from './useWriteTo';

const FACE_PX = 88;
/** Beside the title and the buttons of a dialog, so all of them fit without a scroll. */
const DIALOG_FACE_PX = 56;

export const CHOICE_TITLE = 'Who do you want on your team?';
export const CHOICE_TEXT =
  'Each does one job and remembers how you like it. Write to it here, or tag it in any chat.';

/** The teammates DROIDEX offers, each added with one click and then on show. */
export function TeammateChoice({
  facePx = FACE_PX,
  onAdded,
}: {
  facePx?: number;
  onAdded?: () => void;
}) {
  const writeTo = useWriteTo();
  const offered = useOfferedTeammates();
  const [adding, setAdding] = useState<string>();
  const add = async (teammate: Teammate) => {
    setAdding(teammate.id);
    reactBot(teammate.id, { kind: 'hop' });
    const added = await changeTeammate(teammate);
    setAdding(undefined);
    if (!added) return;
    writeTo(teammate.id);
    onAdded?.();
  };
  return (
    <ul className="bot-columns-offers w-full gap-3">
      {offered.map((teammate) => (
        <Offer
          key={teammate.id}
          teammate={teammate}
          facePx={facePx}
          adding={adding === teammate.id}
          disabled={adding !== undefined}
          onAdd={() => void add(teammate)}
        />
      ))}
    </ul>
  );
}

export function MakeYourOwn({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="ghost" icon={Plus} onClick={onClick}>
      Make your own
    </Button>
  );
}

function Offer({
  teammate,
  facePx,
  adding,
  disabled,
  onAdd,
}: {
  teammate: Teammate;
  facePx: number;
  adding: boolean;
  disabled: boolean;
  onAdd: () => void;
}) {
  const { id, name, about, look } = teammate;
  return (
    <Card as="li" padded className="flex flex-col">
      <div className="flex items-start justify-between">
        <span className="mt-1.5 flex" style={{ marginLeft: -roomBeside(look, facePx) }}>
          <BotAvatar look={look} mood="idle" size={facePx} botId={id} badge={false} interactive />
        </span>
        <Button
          size="sm"
          aria-label={`Add ${name}`}
          loading={adding}
          busy={disabled}
          onClick={onAdd}
        >
          Add
        </Button>
      </div>
      <h3 className="mt-2 truncate text-prose font-semibold text-primary">{name}</h3>
      <p className="mt-1 text-pretty text-body text-secondary">{about}</p>
    </Card>
  );
}

/** What a face leaves free at its left, more for some shapes, so all stand on the edge of the words. */
function roomBeside(look: BotLook, size: number): number {
  const { behind, body, worn } = plushArt(look, size);
  return (Math.min(...[...behind, body, ...worn].map(({ x }) => x)) * size) / 48;
}

/** As wide as one card needs, or two. */
const NARROW = ['confirm', 'form'] as const;

/** The same choice from the list, for one more. */
export function AddTeammate({
  onAdded,
  onClose,
}: {
  onAdded?: (() => void) | undefined;
  onClose: () => void;
}) {
  // As it opened, since the last one goes from the choice before the dialog has closed.
  const [offers] = useState(useOfferedTeammates().length);
  const [own, setOwn] = useState(offers === 0);
  const added = () => {
    onClose();
    onAdded?.();
  };
  if (own) return <TeammateDialog onAdded={onAdded} onClose={onClose} />;
  return (
    <Dialog size={NARROW.at(offers - 1) ?? 'content'} onClose={onClose}>
      <DialogTitle>{CHOICE_TITLE}</DialogTitle>
      <p className="mt-1 text-body text-muted">{CHOICE_TEXT}</p>
      <DialogBody className="bot-form scroll-fade-y mt-5">
        <TeammateChoice facePx={DIALOG_FACE_PX} onAdded={added} />
      </DialogBody>
      <DialogActions>
        <MakeYourOwn
          onClick={() => {
            setOwn(true);
          }}
        />
      </DialogActions>
    </Dialog>
  );
}

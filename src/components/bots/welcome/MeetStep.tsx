import { useState } from 'react';
import type { BotLook } from '@droidex/protocol';
import { Button } from '../../ui/Button';
import { BotLookPickers } from '../BotLookPickers';
import { CURATED_LOOKS } from '../chat/curatedLooks';
import { LookRadios } from '../chat/LookChooser';

/** Its look: twelve faces in a line, or its parts one by one in their place. */
export function MeetStep({ look, onLook }: { look: BotLook; onLook: (look: BotLook) => void }) {
  const [building, setBuilding] = useState(false);
  return (
    <div className="flex h-full flex-col items-center justify-center">
      {building ? (
        <div className="bot-welcome-parts">
          <BotLookPickers value={look} onChange={onLook} />
        </div>
      ) : (
        <LookRadios
          label="Looks"
          looks={CURATED_LOOKS}
          value={look}
          onPick={onLook}
          className="bot-welcome-looks"
        />
      )}
      <Button
        variant="ghost"
        size="sm"
        className="mt-3"
        onClick={() => {
          setBuilding((open) => !open);
        }}
      >
        {building ? 'Back to the looks' : 'Build your own'}
      </Button>
    </div>
  );
}

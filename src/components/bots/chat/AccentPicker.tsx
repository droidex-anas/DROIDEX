import { useRef } from 'react';
import { Check } from '@droidex/icons';
import type { BotSnapshot } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import { ACCENTS, accentStyle, type Accent } from '../accents';
import { Radios } from '../BotLookPickers';
import { accentOf, appearanceOf, lookOf } from '../botView';
import { attempt } from './act';
import { SettingsGroup } from './SettingsGroup';

/** The colour of your texts and the send button. The chat beside it changes as you pick. */
export function AccentPicker({ snapshot }: { snapshot: BotSnapshot }) {
  const saving = useRef(false);
  const pick = async (accent: Accent) => {
    // Each change builds on the one before, so they go one at a time.
    if (saving.current) return;
    saving.current = true;
    await attempt(
      bot.updateProfile({
        expectedRevision: snapshot.profile.revision,
        changes: { appearance: appearanceOf(lookOf(snapshot), accent) },
      }),
    );
    saving.current = false;
  };
  return (
    <SettingsGroup title="Accent">
      <Radios
        label="Accent"
        options={ACCENTS}
        value={accentOf(snapshot)}
        onPick={(accent) => {
          void pick(accent);
        }}
        className="gap-1.5 px-3 pt-1"
        round
      >
        {(accent, picked) => (
          <span
            style={accentStyle(accent)}
            className="bot-accent-fill flex size-control-sm items-center justify-center rounded-full"
          >
            {picked && <Check className="size-icon-sm" aria-hidden="true" />}
          </span>
        )}
      </Radios>
    </SettingsGroup>
  );
}

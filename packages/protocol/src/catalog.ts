import type { z } from 'zod/v3';
import type { skillInfoSchema } from './wire/providers.js';

export type SkillInfo = z.infer<typeof skillInfoSchema>;
export type SkillLocation = SkillInfo['location'];

export type MentionKind = 'skill' | 'app' | 'plugin';

export interface ProviderMention {
  kind: MentionKind;
  name: string;
  path?: string;
}

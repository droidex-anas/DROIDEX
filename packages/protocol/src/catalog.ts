import type { z } from 'zod/v3';
import type { catalogIconSchema, skillInfoSchema } from './wire/providers.js';

export type CatalogIcon = z.infer<typeof catalogIconSchema>;
export type SkillInfo = z.infer<typeof skillInfoSchema>;
export type SkillLocation = SkillInfo['location'];
export type CatalogItemKind = SkillInfo['kind'];
export type CatalogExecution = SkillInfo['execution'];

export type MentionKind = 'skill' | 'app' | 'plugin';

export interface ProviderMention {
  kind: MentionKind;
  name: string;
  path?: string;
}

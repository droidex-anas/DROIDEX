import type { z } from 'zod/v3';
import type { sessionTeammateSchema, teammateSchema } from './wire/teammates.js';

/** A saved way to start a chat: a named agent with its own instructions, AI and autonomy. */
export type Teammate = z.infer<typeof teammateSchema>;
export type SessionTeammate = z.infer<typeof sessionTeammateSchema>;

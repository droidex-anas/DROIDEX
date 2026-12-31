import { lazy } from 'react';
import { named } from '../../lib/lazyNamed';

export const loadBotAvatar = named(() => import('./BotAvatar'), 'BotAvatar');

/** The plush faces. Their pictures stay out of what the app loads first. */
export const LazyBotAvatar = lazy(loadBotAvatar);

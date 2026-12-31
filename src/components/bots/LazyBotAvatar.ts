import { lazy } from 'react';
import { named } from '../../lib/lazyNamed';

/** The plush faces. Their pictures stay out of what the app loads first. */
export const LazyBotAvatar = lazy(named(() => import('./BotAvatar'), 'BotAvatar'));

import { named } from '../../lib/lazyNamed';

// A prompt fetches these as it opens, so a face stands in the first frame of its menu and tags.
export const loadTaggedFace = named(() => import('./TaggedFace'), 'default');
export const loadMentionTag = named(() => import('./MentionTag'), 'default');

import { lazy, Suspense, type ReactNode } from 'react';
import { loadMentionTag } from '../../features/teammates/lazyFaces';
import type { AppLink } from '../../lib/appLinks';
import { replaceMentions } from '../../lib/composePrompt';
import { AppLinkContext } from '../linkActions';
import { Markdown } from '../Markdown';
import { MentionShape } from './MentionShape';

const MentionTag = lazy(loadMentionTag);

function TeammateMention({ link, children }: { link: AppLink; children: ReactNode }) {
  if (link.kind !== 'teammate') return children;
  return (
    <Suspense fallback={<MentionShape name={children} />}>
      <MentionTag name={decodeURIComponent(link.id)} />
    </Suspense>
  );
}

/** `text` with each teammate it names as a link to it, by the id `idOf` gives. */
export const linkMentions = (
  text: string,
  names: readonly string[],
  idOf: (name: string) => string = (name) => name,
) =>
  replaceMentions(
    text,
    names,
    (name) => `[${name.replaceAll('_', '\\_')}](droidex:teammate/${idOf(name)})`,
  );

/** The user's own words, with the teammates they tagged as chips. */
export function TaggedWords({ text, teammates }: { text: string; teammates: readonly string[] }) {
  return (
    <AppLinkContext value={TeammateMention}>
      <Markdown authored>{linkMentions(text, teammates)}</Markdown>
    </AppLinkContext>
  );
}

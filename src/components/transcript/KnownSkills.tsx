import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { SessionSummary } from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { useComposerCatalog } from '../composer/useComposerCatalog';

interface KnownNames {
  /** Every name a prompt can open with: skills, commands and their aliases. */
  leading: ReadonlySet<string>;
  /** The skills a prompt can name mid-sentence, as the composer offers them. */
  skills: readonly string[];
}

const KnownSkillsContext = createContext<KnownNames | null>(null);

/**
 * The skills and commands a chat's harness offers, so a prompt that only opens
 * with a slash (`/tmp is full`) is not drawn as one. It reaches the bubbles as
 * context, which leaves the feed's own props alone when a catalog lands.
 */
export function KnownSkills({
  session,
  children,
}: {
  session: Pick<SessionSummary, 'provider' | 'providerSessionId'> | null;
  children: ReactNode;
}) {
  const { catalog, invocableSkills } = useComposerCatalog({
    provider: session?.provider ?? 'droid',
    providerSessionId: session?.providerSessionId ?? null,
    skills: useStoreSelector((state) => state.skills),
    skillsProviderSessionId: useStoreSelector((state) => state.skillsProviderSessionId),
    providerStatuses: useStoreSelector((state) => state.providerStatuses),
  });
  const names = useMemo(
    () =>
      catalog.length > 0
        ? {
            leading: new Set(catalog.flatMap((row) => [row.name, ...(row.aliases ?? [])])),
            skills: invocableSkills.map((skill) => skill.name),
          }
        : null,
    [catalog, invocableSkills],
  );
  return <KnownSkillsContext.Provider value={names}>{children}</KnownSkillsContext.Provider>;
}

/** The names the harness offers, or null until its catalog has landed. */
export function useKnownSkills(): KnownNames | null {
  return useContext(KnownSkillsContext);
}

const InvokedSkillsContext = createContext<ReadonlySet<string> | null>(null);

/** Inside, inline code naming one of `names` is drawn as that skill's chip. */
export function InvokedSkills({
  names,
  children,
}: {
  names: ReadonlySet<string>;
  children: ReactNode;
}) {
  return <InvokedSkillsContext.Provider value={names}>{children}</InvokedSkillsContext.Provider>;
}

/** `name` when it is a skill the prompt around it invokes, else null. */
export function useInvokedSkill(name: string | null): string | null {
  const names = useContext(InvokedSkillsContext);
  return name !== null && names?.has(name) ? name : null;
}

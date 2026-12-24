import { createContext, useContext, useMemo, type ReactNode } from 'react';

import { inlineSkillLabel, inlineSkillName } from '../../lib/composePrompt';
import { repoPathInProse } from '../../lib/prosePaths';
import type { OpenReviewFileHandler } from '../../lib/reviewFocus';
import { useInvokedSkill } from './KnownSkills';

// A reply names files constantly ("check `docs/architecture.md`"), and those
// mentions open in Review exactly like a tool row's path. The handler reaches
// them through context because react-markdown's element maps are built once at
// module load and settled replies are cached as rendered elements: passing it
// down as a prop would rebuild both on every streamed token.
const ProseFileContext = createContext<{
  onOpenReviewFile: OpenReviewFileHandler | null;
  workspaceRoot?: string;
  worktreeRoot?: string;
}>({ onOpenReviewFile: null });

/**
 * Scopes the file references inside `children`. Without a handler they stay plain
 * inline code, which is also how a prompt the user typed renders: their own text
 * names files they already have open, and a bubble is not a set of controls.
 * The workspace root also resolves relative image references in the same prose.
 */
export function ProseFileLinks({
  onOpenReviewFile,
  workspaceRoot,
  worktreeRoot,
  children,
}: {
  onOpenReviewFile?: OpenReviewFileHandler;
  workspaceRoot?: string;
  // The Git worktree the workspace sits in, which Review also reads from.
  worktreeRoot?: string;
  children: ReactNode;
}) {
  const value = useMemo(
    () => ({ onOpenReviewFile: onOpenReviewFile ?? null, workspaceRoot, worktreeRoot }),
    [onOpenReviewFile, workspaceRoot, worktreeRoot],
  );
  return <ProseFileContext.Provider value={value}>{children}</ProseFileContext.Provider>;
}

export function useProseWorkspaceRoot(): string | undefined {
  return useContext(ProseFileContext).workspaceRoot;
}

/** The roots Review opens files from: the workspace, then its Git worktree. */
export function useReviewRoots(): string[] {
  const { workspaceRoot, worktreeRoot } = useContext(ProseFileContext);
  return [workspaceRoot, worktreeRoot].filter((root): root is string => Boolean(root));
}

export function useProseFileOpen(): OpenReviewFileHandler | null {
  return useContext(ProseFileContext).onOpenReviewFile;
}

// Keeps workspace-relative images resolvable while intentionally stripping
// clickable file mentions inside user-authored text or link labels.
export function ProseWorkspaceOnly({ children }: { children: ReactNode }) {
  const workspaceRoot = useProseWorkspaceRoot();
  return <ProseFileLinks workspaceRoot={workspaceRoot}>{children}</ProseFileLinks>;
}

export function InlineCode({ children }: { children?: ReactNode }) {
  const { onOpenReviewFile } = useContext(ProseFileContext);
  const text = typeof children === 'string' ? children : null;
  const skill = useInvokedSkill(text === null ? null : inlineSkillName(`\`${text}\``));
  if (skill !== null)
    return (
      <span className="skill-mention" data-skill={skill}>
        {inlineSkillLabel(skill)}
      </span>
    );
  const path = text === null ? null : repoPathInProse(text);
  if (!path || !onOpenReviewFile)
    return (
      <code className="inline-code" data-file-path={path ?? undefined}>
        {children}
      </code>
    );
  const open = () => {
    onOpenReviewFile(path);
  };
  // The mention keeps wrapping with the sentence, so the control is the code
  // element itself rather than a button that cannot break a line.
  return (
    <code
      role="button"
      tabIndex={0}
      title="Open in Review"
      data-file-path={path}
      onClick={open}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        open();
      }}
      className="inline-code"
    >
      {children}
    </code>
  );
}

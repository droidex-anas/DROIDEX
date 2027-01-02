// The first prompt of a session copied across harnesses: the request, then the
// source conversation as Markdown. The receiving model reads the whole thing;
// transcript replay strips everything but the request back out for display, so
// the chat shows only what the user asked.
const BRANCH_PROMPT_HEADER = 'DROIDEX branch request:';
const BRANCH_CONTEXT_HEADER = 'Conversation so far:';

export function formatBranchPrompt(request: string, conversation: string): string {
  return [BRANCH_PROMPT_HEADER, request.trim(), '', BRANCH_CONTEXT_HEADER, conversation].join('\n');
}

// The display form of a branch prompt: the request alone. Returns null for
// ordinary prompts.
export function branchPromptDisplayFromText(text: string): string | null {
  if (!text.startsWith(BRANCH_PROMPT_HEADER)) return null;
  const contextIndex = text.indexOf(`\n\n${BRANCH_CONTEXT_HEADER}`);
  return text
    .slice(BRANCH_PROMPT_HEADER.length, contextIndex < 0 ? text.length : contextIndex)
    .trim();
}

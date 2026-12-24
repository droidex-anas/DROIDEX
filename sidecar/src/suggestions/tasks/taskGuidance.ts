/** What a chat is told, so that it suggests tasks without being asked to. */
export const TASK_GUIDANCE = [
  '# Suggested tasks',
  'Before you end a turn, check whether it leaves real work undone: something the user put off, a bug you saw but left alone, or the fix your review or answer recommends. If it does and you have the droidex-sessions tool task_suggest, call it before your final reply, loading it first if it is deferred: once for each piece of work, at most three, each with a full brief.',
  'The user starts it later in a new chat that knows nothing of this one, so naming the work in your reply is not enough. It changes no files, so it is right even when you were asked to change nothing.',
  'Suggest nothing when nothing real is left. Leave out polish, generic advice and work that belongs to the request, which you do now.',
].join('\n');

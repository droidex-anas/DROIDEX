/** A ledger snapshot of one Codex session, as the bridge serves it. */
export function usageSnapshot() {
  return {
    sync: {
      status: 'ready',
      sources: { jsonl: 'ready', openCode: 'ready', droid: 'ready' },
    },
    lifetimeTokens: 42,
    peakDayTokens: 42,
    sessions: 1,
    currentStreak: 1,
    longestStreak: 1,
    trackingSince: 1,
    mostUsedHarness: 'codex',
    days: [
      {
        date: '2026-10-14',
        tokens: 42,
        events: 1,
        tokensComplete: true,
        costMicrousd: null,
        costComplete: false,
      },
    ],
    harnesses: [
      {
        id: 'codex',
        name: 'Codex',
        sessions: 1,
        turns: 1,
        events: 1,
        tokens: 42,
        tokensComplete: true,
        costMicrousd: null,
        costComplete: false,
      },
    ],
    models: [
      {
        id: 'gpt-6',
        name: 'gpt-6',
        sessions: 1,
        turns: 1,
        events: 1,
        tokens: 42,
        tokensComplete: true,
        costMicrousd: null,
        costComplete: false,
      },
    ],
    ranges: { '7d': rangeSummary(), '30d': rangeSummary(), all: rangeSummary() },
    totals: {
      events: 1,
      inputTokens: 40,
      outputTokens: 2,
      cacheWriteTokens: null,
      cacheReadTokens: null,
      reasoningTokens: null,
      providerCostMicrousd: null,
      estimatedCostMicrousd: null,
      tokensComplete: true,
    },
    coverage: { inputTokens: { known: 1, events: 1 } },
    timeZone: 'UTC',
  };
}

function rangeSummary() {
  const counts = { tokens: 42, tokensComplete: true, costMicrousd: null, costComplete: false };
  const row = (id: string, name: string) => ({
    id,
    name,
    sessions: null,
    turns: 1,
    events: 1,
    ...counts,
  });
  return {
    ...counts,
    activeDays: 1,
    events: 1,
    harnesses: [row('codex', 'Codex')],
    models: [row('gpt-6', 'gpt-6')],
  };
}

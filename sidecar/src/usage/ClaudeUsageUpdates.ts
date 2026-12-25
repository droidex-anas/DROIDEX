import type { DatabaseSync, StatementSync } from 'node:sqlite';

import { canonicalModel } from './UsagePricing.js';
import { nullableRowString } from './UsageRows.js';
import { SUM_COLUMNS, type UsageStringTable } from './UsageSchema.js';
import { dayKey } from './UsageSnapshot.js';
import { isClaudeTerminalEvent, type UsageEvent } from './types.js';

/** A streamed Claude message may repeat with finalized usage. */
export class ClaudeUsageUpdates {
  private readonly find: StatementSync;
  private readonly update: StatementSync;
  private readonly updateDaily: StatementSync;

  constructor(
    db: DatabaseSync,
    private readonly strings: UsageStringTable,
    private readonly modelAliases: ReadonlyMap<string, string>,
  ) {
    this.find = db.prepare(`
      SELECT e.*, s_mod.value AS model_name
      FROM usage_event e
      LEFT JOIN usage_string s_mod ON s_mod.id = e.model
      WHERE e.harness_id = ? AND e.dedupe_key = ?
    `);
    this.update = db.prepare(`UPDATE usage_event SET
      ${SUM_COLUMNS.map((column) => `${column} = ?`).join(',')},
      cache_write_1h_tokens = ?, pricing_version = ?, claude_terminal = ? WHERE id = ?`);
    this.updateDaily = db.prepare(`UPDATE usage_daily SET ${SUM_COLUMNS.map(
      (column) =>
        `${column} = CASE WHEN ${column}_known_events + ? = 0 THEN NULL ELSE COALESCE(${column}, 0) + ? END,
       ${column}_known_events = ${column}_known_events + ?`,
    ).join(',')}
      WHERE day = ? AND harness_id = ? AND model_key = ?`);
  }

  replace(event: UsageEvent, timeZone: string): void {
    if (event.harnessId !== 'claude-code') return;
    const previous = this.find.get(event.harnessId, event.dedupeKey);
    if (!previous) return;
    const tokens = (event.inputTokens ?? 0) + (event.outputTokens ?? 0);
    const previousTokens = Number(previous.input_tokens ?? 0) + Number(previous.output_tokens ?? 0);
    if (
      !isClaudeTerminalEvent(event) &&
      (previous.claude_terminal === 1 || tokens <= previousTokens)
    )
      return;
    const values = [
      event.inputTokens,
      event.outputTokens,
      event.cacheWriteTokens,
      event.cacheReadTokens,
      event.reasoningTokens,
      event.providerCostMicrousd,
      event.estimatedCostMicrousd,
      event.providerCostMicrousd ?? event.estimatedCostMicrousd,
    ];
    this.update.run(
      ...values,
      event.cacheWrite1hTokens ?? null,
      this.strings.internNullable(event.pricingVersion),
      Number(isClaudeTerminalEvent(event)),
      Number(previous.id),
    );
    const deltas = SUM_COLUMNS.flatMap((column, index) => {
      const before = previous[column];
      const after = values[index];
      const knownDelta = Number(after !== null) - Number(before !== null);
      return [knownDelta, (after ?? 0) - Number(before ?? 0), knownDelta];
    });
    const model = nullableRowString(previous, 'model_name');
    this.updateDaily.run(
      ...deltas,
      dayKey(Number(previous.ts), timeZone),
      event.harnessId,
      model === null ? '' : canonicalModel(model, this.modelAliases),
    );
  }
}

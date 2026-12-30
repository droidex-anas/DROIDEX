import assert from 'node:assert/strict';
import test from 'node:test';
import { claudeAutoFixHook } from '../providers/claude/claudePermissions.js';
import { openCodePermission } from '../providers/opencode/opencodePermissions.js';
import {
  chatCommand,
  createSessionManagerTestContext,
} from '../testing/sessionManagerTestContext.js';
import type { PrWatchService } from './PrWatchService.js';

const url = 'https://github.com/o/r/pull/1';

test(
  'a chat woken at full access merges the PR that woke it without a question, and no other',
  { timeout: 30_000 },
  async (t) => {
    const watch: Pick<PrWatchService, 'wokenAbout' | 'snapshot'> = {
      wokenAbout: () => [url],
      snapshot: () => [],
    };
    const h = createSessionManagerTestContext({ prWatch: watch as PrWatchService });
    t.after(() => h.dispose());
    await h.create(chatCommand('watch', { autonomy: 'bypass', cwd: h.home }));
    const appSessionId = 'provider-1';
    const chat = h.provider.session(appSessionId);
    await chat.waitForPrompts(1);
    await h.waitForIdle();
    const gate = chat.deferNextStream();
    const options = { autoFix: true };
    const delivery = h.deliverScheduledMessage(appSessionId, 'Watch', () => true, options);
    await chat.waitForPrompts(2);
    const merge = `gh pr merge ${url} --match-head-commit a`;
    const approvals = h.manager.interactions;
    const interactions = approvals.interactionsFor({ id: appSessionId });
    const ask = (command: string) =>
      interactions.requestApproval({
        confirmationType: 'exec',
        signature: command,
        request: {
          appSessionId,
          requestId: command,
          kind: 'exec',
          title: 'Run',
          detail: command,
          raw: { toolName: 'Bash', input: { command } },
          canAlwaysAllow: true,
        },
      });
    try {
      const hook = claudeAutoFixHook(interactions).hooks[0];
      const preToolUse = (toolName: string, toolInput: Record<string, unknown>) =>
        hook(
          {
            hook_event_name: 'PreToolUse',
            permission_mode: 'bypassPermissions',
            tool_name: toolName,
            tool_input: toolInput,
            tool_use_id: 'tool',
            session_id: appSessionId,
            cwd: h.home,
            transcript_path: '/unused',
          },
          'tool',
          { signal: new AbortController().signal },
        );
      const bash = (command: string) => preToolUse('Bash', { command });
      assert.ok(h.manager.isAutoFixTurn(appSessionId));
      assert.match(JSON.stringify(await preToolUse('mcp__github__merge_pull_request', {})), /deny/);
      assert.deepEqual(await preToolUse('mcp__github__create_issue_comment', {}), {});
      assert.equal(await ask('git push origin feature'), 'proceed_once');
      assert.deepEqual(await bash('gh pr comment --body fixed'), {});
      assert.match(JSON.stringify(await bash('gh pr comment 1 && git reset --hard')), /deny/);
      assert.equal(await ask(`${merge} --squash`), 'proceed_once');
      assert.deepEqual(await bash('gh pr merge 1 --repo o/r --merge -A a@b.c'), {});
      const blocked = [
        `${merge} --admin`,
        `${merge} --delete-branch`,
        'cd /another/repo && gh pr merge 1 --squash',
        `${merge} --auto`,
        `${merge} && git reset --hard`,
        merge.replace('o/r/', 'another/repo/'),
        'gh pr merge 2 --squash',
        'git push origin main',
        'git push --force',
        'git reset --hard',
        'gh pr checks 12 --watch',
      ];
      for (const command of blocked) assert.equal(await ask(command), 'refuse');
      const errors = h.events.filter(
        (event) => event.type === 'error' && event.message.startsWith('Auto-fix cannot'),
      );
      assert.equal(errors.length, blocked.length);
      assert.equal(approvals.hasPendingApproval(appSessionId), false);
      for (const [command, optionId] of [
        [merge, 'yes'],
        ['git push --force', 'no'],
        ['gh pr comment --body fixed', 'yes'],
        ['git status', 'yes'],
      ]) {
        const result = await openCodePermission(
          appSessionId,
          {
            sessionId: appSessionId,
            toolCall: { toolCallId: 'test', kind: 'execute', rawInput: { command } },
            options: [
              { kind: 'allow_once', optionId: 'yes', name: 'Allow' },
              { kind: 'reject_once', optionId: 'no', name: 'Deny' },
            ],
          },
          interactions,
          new AbortController().signal,
          { autonomy: 'high', interactionMode: 'auto' },
        );
        assert.deepEqual(result.outcome, { outcome: 'selected', optionId });
      }
      const turn = h.manager['registry'].getLive(appSessionId)?.turn;
      assert.ok(turn);
      const voice = turn.beginDelegatedTurn(Promise.resolve());
      assert.equal(
        interactions.requiresApprovalReview?.('exec', { command: 'git push -f' }),
        false,
      );
      turn.endDelegatedTurn();
      turn.releaseDelegatedTurn(voice);
    } finally {
      gate.resolve();
    }
    await h.waitForIdle();
    await delivery;
    assert.ok(!h.manager.isAutoFixTurn(appSessionId));
    const ordinary = ask('gh pr merge');
    assert.equal(h.manager.interactions.hasPendingApproval(appSessionId), true);
    interactions.cancelPending();
    assert.equal(await ordinary, 'cancel');
  },
);

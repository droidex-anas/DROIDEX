import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkingDirectoryTranscriptSelector } from './useSessionWorkingDirectory';
import { initialState, reducer } from './useStore';
import { withUpdatedTranscript } from '../lib/transcriptStoreMemory';
import { textEvent } from '../test/textEvent';

test('working-directory evidence follows tool corrections, prepends and resets for each source', () => {
  for (const sourceSessionId of [undefined, 'child']) {
    const tool = textEvent('tool', {
      appSessionId: 's1',
      sourceSessionId: sourceSessionId ?? 's1',
      role: sourceSessionId ? 'worker' : 'primary',
      kind: 'tool_call',
      toolName: 'Create',
      toolUseId: 'create-1',
      toolArgs: { cwd: '/repo' },
    });
    const select = createWorkingDirectoryTranscriptSelector('s1', sourceSessionId);
    let state = reducer(initialState, { type: 'SESSION_TRANSCRIPT', event: tool });
    const initial = select(state);
    state = reducer(state, {
      type: 'SESSION_TRANSCRIPT',
      event: textEvent('text', { appSessionId: 's1' }),
    });
    assert.equal(select(state), initial);
    state = reducer(state, {
      type: 'SESSION_TRANSCRIPT',
      event: textEvent('other', { appSessionId: 's2' }),
    });
    assert.equal(select(state), initial);

    state = reducer(state, {
      type: 'SESSION_TRANSCRIPT',
      event: { ...tool, id: 'correction', toolArgs: { cwd: '/worktree' } },
    });
    const corrected = select(state);
    assert.deepEqual(
      corrected.map((event) => event.toolArgs),
      [{ cwd: '/worktree' }],
    );
    const older = { ...tool, id: 'older', toolUseId: 'older', toolArgs: { cwd: '/older' } };
    const olderPage = [textEvent('older-text', { appSessionId: 's1' }), older];
    const previous = state.transcripts.s1;
    state = withUpdatedTranscript(state, 's1', [...olderPage, ...previous], 0, {
      mutation: {
        kind: 'prepend',
        previousLength: previous.length,
        firstChangedIndex: 0,
        insertedCount: olderPage.length,
      },
    });
    assert.deepEqual(
      select(state).map((event) => event.toolArgs),
      [{ cwd: '/older' }, { cwd: '/worktree' }],
    );
    state = withUpdatedTranscript(state, 's1', [tool], 0);
    assert.deepEqual(select(state), [tool]);
    state = withUpdatedTranscript(state, 's1', [], 0);
    assert.deepEqual(select(state), []);
  }
});

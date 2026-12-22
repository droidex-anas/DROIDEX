import assert from 'node:assert/strict';
import test from 'node:test';
import { textEvent } from '../test/textEvent';
import { digestTranscriptMemo } from './activityDigest';

test('a running tool is told in words, never by what an unknown tool was given', () => {
  const activity = (toolName: string, toolArgs: Record<string, string>) =>
    digestTranscriptMemo([textEvent('call', { kind: 'tool_call', toolName, toolArgs })])?.activity;
  assert.equal(activity('Bash', { command: 'cd /repo && npm test' }), 'Running npm test');
  assert.equal(activity('ToolSearch', { query: 'select:droidex-project__report' }), 'Working');
});

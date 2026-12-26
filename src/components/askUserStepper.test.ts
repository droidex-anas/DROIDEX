import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createStepper,
  stepperReducer,
  submissionAnswers,
  type StepperAction,
  type StepperState,
} from './askUserStepper';

const QUESTIONS = [
  {
    index: 0,
    question: 'Which database?',
    options: [{ label: 'SQLite' }, { label: 'Postgres' }],
  },
  { index: 1, question: 'Which host?', options: [{ label: 'Local' }, { label: 'Cloud' }] },
];

function run(actions: StepperAction[]): StepperState {
  return actions.reduce(stepperReducer, createStepper());
}

test('the submission payload carries every question with what it holds, even unanswered', () => {
  const state = run([
    { type: 'pickOption', questionIndex: 0, option: 'Postgres', multiSelect: true },
    { type: 'pickOption', questionIndex: 0, option: 'SQLite', multiSelect: true },
    { type: 'show', step: 1 },
    { type: 'typeAnswer', questionIndex: 1, value: '  Fly.io  ' },
  ]);

  assert.deepEqual(submissionAnswers(QUESTIONS, state), [
    { index: 0, question: 'Which database?', selected: ['Postgres', 'SQLite'] },
    { index: 1, question: 'Which host?', selected: [], custom: 'Fly.io' },
  ]);

  const partial = run([{ type: 'pickOption', questionIndex: 0, option: 'SQLite' }]);
  assert.deepEqual(submissionAnswers(QUESTIONS, partial), [
    { index: 0, question: 'Which database?', selected: ['SQLite'] },
    { index: 1, question: 'Which host?', selected: [] },
  ]);
});

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  answerFor,
  canAdvance,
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

test('picking an option replaces typed text; a blank answer cannot advance', () => {
  const state = run([
    { type: 'typeAnswer', questionIndex: 0, value: 'Turso' },
    { type: 'pickOption', questionIndex: 0, option: 'Postgres' },
  ]);

  assert.deepEqual(answerFor(state, 0).selected, ['Postgres']);
  assert.equal(answerFor(state, 0).custom, '');
  assert.equal(canAdvance(state, 0), true);

  const blank = run([{ type: 'typeAnswer', questionIndex: 0, value: '   ' }]);
  assert.equal(canAdvance(blank, 0), false);
});

test('one choice replaces the last one, several toggle inside the answer', () => {
  const single = run([
    { type: 'pickOption', questionIndex: 0, option: 'SQLite' },
    { type: 'pickOption', questionIndex: 0, option: 'Postgres' },
  ]);
  assert.deepEqual(answerFor(single, 0).selected, ['Postgres']);

  const multi = run([
    { type: 'pickOption', questionIndex: 0, option: 'SQLite', multiSelect: true },
    { type: 'pickOption', questionIndex: 0, option: 'Postgres', multiSelect: true },
  ]);
  assert.deepEqual(answerFor(multi, 0).selected, ['SQLite', 'Postgres']);

  const unpicked = stepperReducer(multi, {
    type: 'pickOption',
    questionIndex: 0,
    option: 'SQLite',
    multiSelect: true,
  });
  assert.deepEqual(answerFor(unpicked, 0).selected, ['Postgres']);
});

test('typing replaces a single choice and joins several', () => {
  const single = run([
    { type: 'pickOption', questionIndex: 0, option: 'SQLite' },
    { type: 'typeAnswer', questionIndex: 0, value: 'Turso' },
  ]);
  assert.deepEqual(answerFor(single, 0).selected, []);
  assert.equal(answerFor(single, 0).custom, 'Turso');

  const multi = run([
    { type: 'pickOption', questionIndex: 0, option: 'SQLite', multiSelect: true },
    { type: 'typeAnswer', questionIndex: 0, value: 'Turso', multiSelect: true },
  ]);
  assert.deepEqual(answerFor(multi, 0).selected, ['SQLite']);
  assert.equal(answerFor(multi, 0).custom, 'Turso');

  // Picking another option keeps the typed answer: it is still sent.
  const more = stepperReducer(multi, {
    type: 'pickOption',
    questionIndex: 0,
    option: 'Postgres',
    multiSelect: true,
  });
  assert.equal(answerFor(more, 0).custom, 'Turso');
});

test('answers stay attached to their own question when moving between them', () => {
  const state = run([
    { type: 'pickOption', questionIndex: 0, option: 'SQLite' },
    { type: 'show', step: 1 },
    { type: 'typeAnswer', questionIndex: 1, value: 'Fly.io' },
    { type: 'show', step: 0 },
    { type: 'pickOption', questionIndex: 0, option: 'Postgres' },
    { type: 'show', step: 1 },
  ]);

  assert.deepEqual(answerFor(state, 0).selected, ['Postgres']);
  assert.equal(answerFor(state, 1).custom, 'Fly.io');
});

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

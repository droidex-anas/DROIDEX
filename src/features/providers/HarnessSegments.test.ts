import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Children,
  createElement,
  type ComponentProps,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ProviderKind, ProviderStatus } from '@droidex/protocol';
import { noteOnboardingState } from '../../lib/onboarding';
import HarnessSegments from './HarnessSegments';

type SegmentsProps = ComponentProps<typeof HarnessSegments>;
type KeyHandler = (event: KeyboardEvent<HTMLDivElement>) => void;

function renderSegments(provider: ProviderKind, statuses: ProviderStatus[]): string {
  return renderToStaticMarkup(
    createElement(HarnessSegments, {
      provider,
      statuses,
      onSelect: () => undefined,
    }),
  );
}

function captureKeyDown(props: SegmentsProps): KeyHandler {
  let onKeyDown: KeyHandler | undefined;
  function Probe() {
    const element = HarnessSegments(props) as ReactElement<{ onKeyDown?: KeyHandler }>;
    onKeyDown = element.props.onKeyDown;
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  assert.ok(onKeyDown, 'HarnessSegments should attach onKeyDown to its radiogroup');
  return onKeyDown;
}

function captureClick(props: SegmentsProps, index: number): () => void {
  let group: ReactElement<{ children?: ReactNode }> | undefined;
  function Probe() {
    group = HarnessSegments(props) as ReactElement<{ children?: ReactNode }>;
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  assert.ok(group, 'HarnessSegments should render its radiogroup');
  const tooltip = Children.toArray(group.props.children)[index] as
    | ReactElement<{ children?: ReactElement<{ onClick?: unknown }> }>
    | undefined;
  const onClick = tooltip?.props.children?.props.onClick;
  assert.equal(typeof onClick, 'function');
  return onClick as () => void;
}

function dispatchKey(handler: KeyHandler, key: string) {
  let prevented = false;
  let stopped = false;
  let nativeStopped = false;
  handler({
    key,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stopped = true;
    },
    nativeEvent: {
      stopPropagation() {
        nativeStopped = true;
      },
    },
  } as unknown as KeyboardEvent<HTMLDivElement>);
  return { prevented, stopped, nativeStopped };
}

const ready = (provider: ProviderKind): ProviderStatus => ({
  provider,
  readiness: 'ready',
  models: [],
});

test('renders only runnable harnesses in a balanced multi-row radiogroup', () => {
  const html = renderSegments('opencode', [
    ready('droid'),
    { provider: 'claude', readiness: 'unauthenticated' },
    ready('codex'),
    { provider: 'devin', readiness: 'missing' },
    ready('opencode'),
  ]);

  assert.match(html, /role="radiogroup"/);
  assert.match(html, /grid-cols-3/);
  assert.equal((html.match(/role="radio"/g) ?? []).length, 3);
  assert.equal((html.match(/aria-checked="true"/g) ?? []).length, 1);
  assert.equal((html.match(/disabled=""/g) ?? []).length, 0);
  assert.equal((html.match(/Claude/g) ?? []).length, 0);
  assert.equal((html.match(/Devin/g) ?? []).length, 0);
  assert.equal((html.match(/tabindex="0"/g) ?? []).length, 1);
  assert.match(html, /aria-checked="true"[^>]*tabindex="0"[\s\S]*?>OpenCode</);
});

test('renders only the harnesses chosen in setup', () => {
  noteOnboardingState({ completed: true, version: 1, enabledAgents: ['grok', 'copilot'] });
  try {
    const html = renderSegments('grok', [ready('opencode'), ready('grok'), ready('copilot')]);
    assert.equal((html.match(/role="radio"/g) ?? []).length, 2);
    assert.equal((html.match(/OpenCode/g) ?? []).length, 0);
    assert.match(html, /Grok/);
    assert.match(html, /Copilot/);
  } finally {
    noteOnboardingState({ completed: true, version: 1 });
  }
});

test('renders nothing while no harness is runnable', () => {
  assert.equal(renderSegments('opencode', []), '');
  assert.equal(
    renderSegments('opencode', [{ provider: 'opencode', readiness: 'unauthenticated' }]),
    '',
  );
});

test('clicking the visible fallback selection still selects it', () => {
  const selected: ProviderKind[] = [];
  const click = captureClick(
    {
      provider: 'grok',
      statuses: [ready('grok'), { provider: 'opencode', readiness: 'unauthenticated' }],
      onSelect: (kind) => selected.push(kind),
    },
    0,
  );

  click();

  assert.deepEqual(selected, ['grok']);
});

test('keeps the radiogroup keyboard-reachable when the selected harness is unavailable', () => {
  const html = renderSegments('opencode', [
    { provider: 'droid', readiness: 'missing' },
    ready('claude'),
    { provider: 'opencode', readiness: 'unauthenticated' },
  ]);

  assert.equal((html.match(/tabindex="0"/g) ?? []).length, 1);
  assert.match(html, /aria-checked="false"[^>]*tabindex="0"[\s\S]*?>Claude</);
});

test('contains ArrowDown and ArrowUp inside the harness group while skipping unavailable harnesses', () => {
  const selected: ProviderKind[] = [];
  const statuses: ProviderStatus[] = [
    ready('droid'),
    { provider: 'claude', readiness: 'unauthenticated' },
    ready('codex'),
    { provider: 'devin', readiness: 'missing' },
    ready('opencode'),
  ];
  const onKeyDown = captureKeyDown({
    provider: 'droid',
    statuses,
    onSelect: (kind) => selected.push(kind),
  });

  assert.deepEqual(dispatchKey(onKeyDown, 'ArrowDown'), {
    prevented: true,
    stopped: true,
    nativeStopped: true,
  });
  assert.deepEqual(dispatchKey(onKeyDown, 'ArrowUp'), {
    prevented: true,
    stopped: true,
    nativeStopped: true,
  });
  assert.deepEqual(selected, ['codex', 'opencode']);

  // Unhandled keys such as Escape still bubble to close the surrounding popover.
  assert.deepEqual(dispatchKey(onKeyDown, 'Escape'), {
    prevented: false,
    stopped: false,
    nativeStopped: false,
  });
});

test('still blocks ArrowDown from leaking when only one harness is runnable', () => {
  const selected: ProviderKind[] = [];
  const onKeyDown = captureKeyDown({
    provider: 'droid',
    statuses: [
      ready('droid'),
      { provider: 'claude', readiness: 'missing' },
      { provider: 'codex', readiness: 'missing' },
      { provider: 'devin', readiness: 'missing' },
      { provider: 'opencode', readiness: 'missing' },
    ],
    onSelect: (kind) => selected.push(kind),
  });

  assert.deepEqual(dispatchKey(onKeyDown, 'ArrowDown'), {
    prevented: true,
    stopped: true,
    nativeStopped: true,
  });
  assert.deepEqual(selected, []);
});

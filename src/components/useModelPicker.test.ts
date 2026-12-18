import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { ClientCommand, ModelInfo, ProviderStatus } from '@droidex/protocol';
import { bridge } from '../lib/bridge';
import { initialState, StaticStoreProvider, type Action, type AppState } from '../hooks/useStore';
import { sessionSummary } from '../test/sessionSummary';
import useModelPicker from './useModelPicker';
import useModelFilter from './useModelFilter';

function createNullRenderRoot(t: TestContext) {
  const document = {
    nodeType: 9,
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
  };
  const window = {
    document,
    HTMLIFrameElement: class {},
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  };
  const restoreGlobals: Array<() => void> = [];
  for (const [key, value] of Object.entries({ window, document, IS_REACT_ACT_ENVIRONMENT: true })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    restoreGlobals.push(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const container = {
    nodeType: 1,
    tagName: 'DIV',
    ownerDocument: document,
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    addEventListener() {},
    removeEventListener() {},
    textContent: '',
  };
  const root = createRoot(container as unknown as HTMLElement);
  t.after(async () => {
    await act(async () => root.unmount());
    for (const restore of restoreGlobals) restore();
  });
  return root;
}

const droidModel: ModelInfo = {
  id: 'custom:fast-builder',
  displayName: 'Fast Builder',
  provider: 'factory',
  isCustom: true,
};

function pickerState(overrides: Partial<AppState> = {}): AppState {
  return {
    ...initialState,
    models: [droidModel],
    draftProvider: 'droid',
    ...overrides,
  };
}

type PickerSnapshot = ReturnType<typeof useModelPicker> & {
  filter: ReturnType<typeof useModelFilter>;
};

function PickerHarness({
  appSessionId,
  onPicker,
}: {
  appSessionId: string | null;
  onPicker?: (picker: PickerSnapshot) => void;
}) {
  const picker = useModelPicker({ appSessionId, singleAgent: true });
  const filter = useModelFilter(picker.catalog, picker.provider);
  onPicker?.({ ...picker, filter });
  return null;
}

function mockCatalogCommands(t: TestContext): ClientCommand['type'][] {
  const sent: ClientCommand['type'][] = [];
  t.mock.method(bridge, 'send', (command: ClientCommand) => {
    if (command.type === 'provider.refresh' || command.type === 'catalog.models') {
      sent.push(command.type);
    }
    return true;
  });
  return sent;
}

function count(sent: ClientCommand['type'][], type: ClientCommand['type']): number {
  return sent.filter((command) => command === type).length;
}

async function renderPicker(
  root: ReturnType<typeof createNullRenderRoot>,
  state: AppState,
  appSessionId: string | null,
  dispatch: (action: Action) => void = () => undefined,
  onPicker?: (picker: PickerSnapshot) => void,
) {
  await act(async () => {
    root.render(
      createElement(
        StaticStoreProvider,
        { state, dispatch },
        createElement(PickerHarness, { appSessionId, onPicker }),
      ),
    );
  });
}

test('an existing chat picker refreshes providers and the Droid catalog on open', async (t) => {
  const root = createNullRenderRoot(t);
  const sent = mockCatalogCommands(t);
  const session = sessionSummary('session-a');

  await renderPicker(
    root,
    pickerState({ sessions: { [session.appSessionId]: session } }),
    session.appSessionId,
  );

  assert.equal(count(sent, 'provider.refresh'), 1);
  assert.equal(count(sent, 'catalog.models'), 1);
});

test('a provider change within the same picker opening does not refresh again', async (t) => {
  const root = createNullRenderRoot(t);
  const sent = mockCatalogCommands(t);
  const claudeStatus: ProviderStatus = {
    provider: 'claude',
    readiness: 'ready',
    models: [
      {
        id: 'claude-sonnet',
        displayName: 'Claude Sonnet',
        isCustom: false,
      },
    ],
  };
  const initialPickerState = pickerState({ providerStatuses: [claudeStatus] });

  await renderPicker(root, initialPickerState, null);
  await renderPicker(root, { ...initialPickerState, draftProvider: 'claude' }, null);

  assert.equal(count(sent, 'provider.refresh'), 1);
  assert.equal(count(sent, 'catalog.models'), 1);
});

test('reselecting the visible fallback harness commits it without clearing filters', async (t) => {
  const root = createNullRenderRoot(t);
  mockCatalogCommands(t);
  const actions: Action[] = [];
  let picker: PickerSnapshot | undefined;
  await renderPicker(
    root,
    pickerState({
      draftProvider: 'opencode',
      providerStatuses: [
        { provider: 'grok', readiness: 'ready', models: [] },
        { provider: 'opencode', readiness: 'unauthenticated' },
      ],
    }),
    null,
    (action) => actions.push(action),
    (current) => {
      picker = current;
    },
  );
  assert.ok(picker);

  await act(async () => {
    picker.filter.setQuery('grok');
    picker.filter.setCat('custom');
  });
  await act(async () => picker.selectHarness('grok'));

  assert.deepEqual(actions, [{ type: 'SET_DRAFT_PROVIDER', provider: 'grok' }]);
  assert.equal(picker.filter.query, 'grok');
  assert.equal(picker.filter.cat, 'custom');

  await act(async () => picker.selectHarness('droid'));
  await renderPicker(
    root,
    pickerState({
      draftProvider: 'droid',
      providerStatuses: [
        { provider: 'grok', readiness: 'ready', models: [] },
        { provider: 'opencode', readiness: 'unauthenticated' },
      ],
    }),
    null,
    (action) => actions.push(action),
    (current) => {
      picker = current;
    },
  );
  assert.equal(picker.filter.query, '');
  assert.equal(picker.filter.cat, 'all');
});

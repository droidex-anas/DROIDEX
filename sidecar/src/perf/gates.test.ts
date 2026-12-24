import assert from 'node:assert/strict';
import test from 'node:test';

import { diffProbes, type AbProbeResult } from './abCompare.js';
import { expectedMarkerSamples, evaluateProbeGates, evaluateReplayGates } from './gates.js';
import { metricClass } from './metricKind.js';
import { resolveScenario } from './scenario.js';

test('diffProbes classifies metrics and never fabricates a baseline for candidate-only ids', () => {
  const baseline: AbProbeResult = {
    treeRoot: 'main',
    notes: [],
    metrics: [{ id: 'bundle.initialJsBytes', value: 2_000_000, unit: 'bytes', method: 'dist' }],
  };
  const candidate: AbProbeResult = {
    treeRoot: 'head',
    notes: [],
    metrics: [
      { id: 'bundle.initialJsBytes', value: 1_200_000, unit: 'bytes', method: 'dist' },
      { id: 'sidecar.eventReductionRatio', value: 0.4, unit: 'ratio', method: 'replay' },
    ],
  };
  const metrics = diffProbes(baseline, candidate);
  const bundle = metrics.find((metric) => metric.id === 'bundle.initialJsBytes');
  const reduction = metrics.find((metric) => metric.id === 'sidecar.eventReductionRatio');
  assert.equal(bundle?.class, 'ab');
  assert.equal(bundle?.delta, -800_000);
  assert.equal(reduction?.class, 'candidate');
  assert.equal(reduction?.baseline, null);
  assert.equal(reduction?.delta, null);

  // The A/B catalog never labels sidecar pipeline metrics as ab.
  for (const id of ['feed.mountedRowsAt10k', 'sidecar.readyMs', 'sidecar.firstSessionsListMs'])
    assert.equal(metricClass(id), 'ab', id);
  assert.equal(metricClass('sidecar.pendingEventsMax'), 'candidate');
});

test('replay gates fail on marker loss and pass a clean smoke-shaped snapshot', () => {
  const spec = resolveScenario('smoke', { deltasPerTurn: 20, toolMarkerEvery: 20 });
  assert.equal(expectedMarkerSamples(spec), 2);
  const sidecar = emptySidecar({ livePrimarySessions: 1 });
  const fail = evaluateReplayGates(spec, sidecar, {
    appendedReceived: 0,
    appendToReceiveMs: { count: 0 },
    providerToReceiveMs: { count: 0 },
    firstTokenMs: { count: 0 },
    markerSamples: 0,
    firstTokenSamples: 0,
    bytesReceived: 0,
  });
  assert.equal(fail.results.find((result) => result.id === 'sidecar.markerLoss')?.status, 'fail');
  assert.equal(fail.hardPassed, false);

  const pass = evaluateReplayGates(spec, sidecar, {
    appendedReceived: 4,
    appendToReceiveMs: { count: 4 },
    providerToReceiveMs: { count: 2 },
    firstTokenMs: { count: 1 },
    markerSamples: 2,
    firstTokenSamples: 1,
    bytesReceived: 100,
  });
  assert.equal(pass.results.find((result) => result.id === 'sidecar.markerLoss')?.status, 'pass');
  assert.equal(pass.results.find((result) => result.id === 'sidecar.rssBytes')?.mode, 'warn');
});

test('probe gates pass the measured numbers, fail each regression or lost measurement, and leave the canvas unmeasured without Chromium', () => {
  const measured = {
    mountedRowsAt10k: 26,
    rowVisitsPerTailDeltaAt10k: 26,
    eventsRebuiltPerDelta: 2,
    terminalDeliveriesPerFlood: 4,
    livePrimarySessionsAfterSoak: 0,
  };
  const canvas = {
    reactCommitsPerPanFrame: 0.03,
    reactCommitsPerZoomFrame: 1,
    reactCommitsPerDragFrame: 0.05,
    reactCommitsPerMarqueeFrame: 0.06,
    reactCommitsPerEditHoverFrame: 0.49,
    reactCommitsPerLayersSweepFrame: 0,
    layoutReadsPerPanFrame: 6,
    longTasksDuringGestures: 0,
    panBusyP95Ms: 3,
    panOverBudgetShare: 0,
    panRafP95Ms: 17,
  };
  assert.equal(evaluateProbeGates({ ...measured, ...canvas }).hardPassed, true);
  for (const regression of [
    {
      mountedRowsAt10k: 10_000,
      rowVisitsPerTailDeltaAt10k: 10_000,
      eventsRebuiltPerDelta: 200,
      terminalDeliveriesPerFlood: 1_000,
      livePrimarySessionsAfterSoak: 3,
    },
    { reactCommitsPerPanFrame: 1 },
    { reactCommitsPerZoomFrame: 2 },
    // One commit a frame is a drag drawn through React.
    { reactCommitsPerDragFrame: 1 },
    // So is a marquee band, an Edit outline or a Layers row that renders the board.
    { reactCommitsPerMarqueeFrame: 1 },
    { reactCommitsPerEditHoverFrame: 1 },
    { reactCommitsPerLayersSweepFrame: 1 },
    { longTasksDuringGestures: 1 },
  ])
    assert.equal(
      evaluateProbeGates({ ...measured, ...canvas, ...regression }).hardPassed,
      false,
      JSON.stringify(regression),
    );
  // Slow frames warn and never fail.
  assert.equal(evaluateProbeGates({ ...measured, ...canvas, panBusyP95Ms: 30 }).hardPassed, true);

  // A run that measured its pan but lost its drags fails the drag gate.
  const lostDrags = evaluateProbeGates({ ...measured, ...canvas, reactCommitsPerDragFrame: null });
  assert.equal(lostDrags.hardPassed, false);
  assert.equal(
    lostDrags.results.find((result) => result.id === 'canvas.reactCommitsPerDragFrame')?.status,
    'fail',
  );

  const withoutChromium = evaluateProbeGates({
    ...measured,
    reactCommitsPerPanFrame: null,
    reactCommitsPerZoomFrame: null,
    reactCommitsPerDragFrame: null,
    reactCommitsPerMarqueeFrame: null,
    reactCommitsPerEditHoverFrame: null,
    reactCommitsPerLayersSweepFrame: null,
    layoutReadsPerPanFrame: null,
    longTasksDuringGestures: null,
    panBusyP95Ms: null,
    panOverBudgetShare: null,
    panRafP95Ms: null,
  });
  assert.equal(withoutChromium.hardPassed, true);
  const unmeasured = withoutChromium.results.filter((result) => result.id.startsWith('canvas.'));
  assert.equal(unmeasured.length, 11);
  assert.ok(unmeasured.every((result) => result.status === 'unmeasured'));
});

function emptySidecar(resources: { livePrimarySessions: number }) {
  const emptyHist = { count: 0 };
  return {
    pid: 1,
    startedAt: 0,
    uptimeMs: 0,
    counters: {
      normalized: 0,
      persisted: 0,
      persistenceFailures: 0,
      persistenceRecoveries: 0,
      emitted: 0,
      transportSends: 0,
      coalesceFlushes: 0,
      transportBatches: 0,
      transportLogicalEvents: 0,
      transportDeliveredEvents: 0,
      transportImmediateBatches: 0,
      transportReplayedBatches: 0,
      transportReplayedEvents: 0,
      transportBackpressureDisconnects: 0,
    },
    histograms: {
      normalizeMs: emptyHist,
      persistenceStartupMs: emptyHist,
      persistMs: emptyHist,
      persistenceBoundaryMs: emptyHist,
      emitMs: emptyHist,
      transportMs: emptyHist,
      coalesceMerged: emptyHist,
      transportBatchEvents: emptyHist,
      transportBatchBytes: emptyHist,
      transportQueueDelayMs: emptyHist,
    },
    transport: {
      bytesTotal: 0,
      bytesPerSecondAvg: 0,
      bytesPerSecondRecent: 0,
      eventReductionRatio: 0,
      clientBufferedBytesMax: 0,
      replayBytesTotal: 0,
      queue: {
        pendingEvents: 0,
        pendingEstimatedBytes: 0,
        oldestPendingAgeMs: 0,
        pendingEventsMax: 0,
        pendingEstimatedBytesMax: 0,
        oldestPendingAgeMsMax: 0,
      },
      replayBuffer: { batches: 0, bytes: 0, batchesMax: 0, bytesMax: 0 },
    },
    eventLoop: null,
    resources: {
      livePrimarySessions: resources.livePrimarySessions,
      childAgentsTotal: 0,
      childAgentsActive: 0,
      childAgentsLive: 0,
      childAgentsQueued: 0,
      contextPollers: 0,
      contextPollersActive: 0,
      autoCompactionWatchdogs: 0,
      sessionFileWatchers: 0,
    },
    process: { rssBytes: 1, heapUsedBytes: 1, heapTotalBytes: 1, cpuUserMs: 1, cpuSystemMs: 0 },
  };
}

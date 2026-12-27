// Electron main-process performance gauges.

function createPerformanceMetricsCollector({
  countPtys,
  listWebContents,
  nativeBrowserCounts,
  terminalCounts,
  powerTier,
  onSample,
}) {
  const cpuBaseline = process.cpuUsage();

  function collect() {
    const webContentsList = listWebContents();
    const cpu = process.cpuUsage(cpuBaseline);
    const memory = process.memoryUsage();
    const metrics = {
      timestamp: Date.now(),
      webContentsTotal: webContentsList.length,
      ptys: countPtys(),
      nativeBrowsers: nativeBrowserCounts(),
      terminals: terminalCounts(),
      powerTier: powerTier(),
      memory: {
        rssBytes: memory.rss,
        heapUsedBytes: memory.heapUsed,
        heapTotalBytes: memory.heapTotal,
      },
      cpu: {
        userMs: Math.round(cpu.user / 1000),
        systemMs: Math.round(cpu.system / 1000),
      },
    };
    onSample(metrics);
    return metrics;
  }

  return { collect };
}

module.exports = { createPerformanceMetricsCollector };

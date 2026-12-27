import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { CompileFailedError, CompilerWorker } from './compiler.js';
import { checkCodeQuality } from './designCodeQuality.js';
import { checkDesignSystemAdherence } from './designSystemAdherence.js';
import { readDesignSystem } from './designSystems.js';
import type { CanvasDiagnostic, SourceFiles } from '@droidex/protocol';
import { compileInput } from '../testing/canvasCompilerSupport.js';

const STRAYING: SourceFiles = {
  'main.tsx': `import { Card } from '@droidex/design-system';
import './styles.css';

export default function Report() {
  return (
    <Card className="bg-slate-900 data-[state=open]:bg-slate-800">
      <h1 className="text-[#e2e8f0] font-serif">Orders</h1>
      <svg><path stroke="#4f6fbe" /></svg>
      <p style={{ backgroundColor: 'white' }}>Order #1042</p>
    </Card>
  );
}
`,
  'styles.css': `:root {
  --ds-accent: #d9480f;
}
.report-title {
  color: rgb(15 23 42);
  font-family: Georgia, serif;
}
`,
};

function places(diagnostics: CanvasDiagnostic[]): string[] {
  return diagnostics.map(({ code, file, line }) => `${code} ${file ?? ''}:${String(line ?? '')}`);
}

const worker = new CompilerWorker();
after(() => worker.terminate());

test('the compiler fails a straying build under strict and builds it with notes under guide', async () => {
  const designSystem = { id: 'droidex', version: 1, mode: 'dark' } as const;
  const pinned = await readDesignSystem(designSystem);
  const expected = (rule: 'guide' | 'strict') =>
    places(checkDesignSystemAdherence(STRAYING, pinned, rule).diagnostics);
  const guided = await worker.compile(
    { ...compileInput(STRAYING, 'guide'), designSystem },
    new AbortController().signal,
  );
  // A guided build carries its code-quality notes beside the kit findings.
  assert.deepEqual(places(guided.diagnostics), [
    ...expected('guide'),
    ...places(checkCodeQuality(STRAYING, pinned, 'guide')),
  ]);

  await assert.rejects(
    worker.compile(
      { ...compileInput(STRAYING, 'strict'), designSystem },
      new AbortController().signal,
    ),
    (error) => {
      assert.ok(error instanceof CompileFailedError);
      assert.deepEqual(places(error.diagnostics), expected('strict'));
      return true;
    },
  );
});

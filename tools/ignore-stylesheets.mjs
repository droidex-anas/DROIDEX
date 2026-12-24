// Lets Node run components that import a stylesheet. `run-tests.mjs` bundles
// them away; the coverage run loads the source files directly.
import { registerHooks } from 'node:module';

registerHooks({
  load(url, context, nextLoad) {
    return url.endsWith('.css')
      ? { format: 'module', source: '', shortCircuit: true }
      : nextLoad(url, context);
  },
});

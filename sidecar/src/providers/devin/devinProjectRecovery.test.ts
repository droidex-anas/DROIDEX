import test from 'node:test';
import { fixture } from '../../testing/devinProviderFixture.js';
import { projectWorkerRecovery } from '../../testing/projectWorkerRecovery.js';

test(
  'Devin sends Project worker guidance for recovery and normal turns without recording it',
  { timeout: 12_000 },
  async (t) => {
    const recovery = projectWorkerRecovery();
    try {
      const h = await fixture(t);
      const session = await h.create();
      await session.close();
      await recovery.verify('devin', session.providerSessionId, h.cwd, h.requests);
    } finally {
      await recovery.close();
    }
  },
);

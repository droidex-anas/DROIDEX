import { join } from 'node:path';
import type { HarnessQuestions } from '../acp/acpQuestion.js';

/**
 * Copilot has no way to delete a session, so it gets a home inside the question's folder.
 * That also leaves out the user's hooks, plugins, servers and instructions. Its sign-in is
 * in the system's credential store, or in a variable, and still counts.
 */
export const copilotQuestions: HarnessQuestions = {
  minimumVersion: '1.0.129',
  // Given to an agent of its own, they lose to Copilot's: it goes on with the work it reads about.
  instructionsInPrompt: true,
  start: (folder) =>
    Promise.resolve({
      launchArgs: [
        '--acp',
        '--stdio',
        // An update would be downloaded into the question's folder, and again for the next one.
        '--no-auto-update',
        '--disable-builtin-mcps',
        // An empty list leaves none. A name it does not know would be said in the answer.
        '--available-tools=',
      ],
      env: { COPILOT_HOME: join(folder, 'home') },
    }),
};

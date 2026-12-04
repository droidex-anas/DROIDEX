import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
const failures = [];
const MAX_AGENT_BYTES = 10_000;

if (!agents.startsWith('# Agent Instructions\n')) {
  failures.push('AGENTS.md must start with `# Agent Instructions`.');
}
if (Buffer.byteLength(agents) > MAX_AGENT_BYTES) {
  failures.push(
    `AGENTS.md is ${Buffer.byteLength(agents)} bytes; the root instruction budget is ${MAX_AGENT_BYTES}.`,
  );
}
for (const generatedSection of ['## Project map', '## Environment variables']) {
  if (agents.includes(generatedSection)) {
    failures.push(`AGENTS.md duplicates generated reference section ${generatedSection}.`);
  }
}
if (!agents.includes('sidecar/regression/')) {
  failures.push('AGENTS.md must state the held-out regression boundary.');
}
if (!agents.includes('docs/generated/project-reference.md')) {
  failures.push('AGENTS.md must point to the generated command/environment inventory.');
}

if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`AGENTS.md is within budget and delegates generated reference material.`);
}

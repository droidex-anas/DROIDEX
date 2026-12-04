import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const defaultProtocolSourcePath = fileURLToPath(
  new URL('../packages/protocol/src/events.ts', import.meta.url),
);
const bridgeProtocolDeclaration =
  /^export\s+const\s+BRIDGE_PROTOCOL_VERSION\s*=\s*(\d+)\s+as\s+const\s*;/gm;

export function readBridgeProtocolVersion(sourcePath = defaultProtocolSourcePath) {
  let sourceText;
  try {
    sourceText = readFileSync(sourcePath, 'utf8');
  } catch (error) {
    throw new Error(`Unable to read bridge protocol source at ${sourcePath}.`, { cause: error });
  }
  const matches = [...sourceText.matchAll(bridgeProtocolDeclaration)];
  if (matches.length !== 1) {
    throw new Error(
      `Unable to parse exactly one BRIDGE_PROTOCOL_VERSION declaration in ${sourcePath}.`,
    );
  }
  const version = Number(matches[0][1]);
  if (!Number.isSafeInteger(version) || version <= 0) {
    throw new Error(`BRIDGE_PROTOCOL_VERSION in ${sourcePath} is not a positive safe integer.`);
  }
  return version;
}

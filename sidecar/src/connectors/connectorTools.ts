import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';

import type { ConnectorTool } from './connectorsFile.js';

/** `mcp__server__tool` is held to 64 characters by some models. */
const MAX_TOOL_NAME = 64;

/** The tools under names every harness can call, with what the service says each one does. */
export function usableTools(server: string, listed: readonly Tool[]): ConnectorTool[] {
  const validator = new AjvJsonSchemaValidator();
  const limit = MAX_TOOL_NAME - `mcp__${server}__`.length;
  const taken = new Set<string>();
  return listed.map(({ name: remoteName, description, inputSchema, annotations }) => {
    const base = remoteName.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, limit) || 'tool';
    let name = base;
    for (let number = 2; taken.has(name); number += 1) {
      const suffix = `_${String(number)}`;
      name = base.slice(0, limit - suffix.length) + suffix;
    }
    taken.add(name);
    return {
      name,
      remoteName,
      ...(description ? { description } : {}),
      inputSchema: isReadable(validator, inputSchema) ? inputSchema : { type: 'object' },
      ...(annotations?.readOnlyHint === undefined ? {} : { readOnly: annotations.readOnlyHint }),
      ...(annotations?.destructiveHint === undefined
        ? {}
        : { destructive: annotations.destructiveHint }),
    };
  });
}

/** One malformed schema makes a harness refuse the whole chat, so that tool goes without. */
function isReadable(validator: AjvJsonSchemaValidator, schema: Tool['inputSchema']): boolean {
  try {
    validator.getValidator(schema);
    return true;
  } catch {
    return false;
  }
}

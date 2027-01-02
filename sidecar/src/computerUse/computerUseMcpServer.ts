import { createSdkMcpServer, tool } from '@factory/droid-sdk/node';
import { COMPUTER_USE_LEVELS } from '@droidex/protocol';
import { z } from 'zod';
import { safeTool } from '../mcpToolUtils.js';
import { APP_ACTIONS, type ComputerUse } from './ComputerUse.js';
import { COMPUTER_USE_MCP_SERVER_NAME, COMPUTER_USE_TOOL } from './computerUsePolicy.js';

const IS_WINDOWS = process.platform === 'win32';

const inputShape = {
  action: z.enum(['apps', 'request_access', ...APP_ACTIONS]),
  app: z
    .string()
    .min(1)
    .max(255)
    .optional()
    .describe('Its name, or its bundle ID when two share a name. Needed except for apps.'),
  ref: z
    .string()
    .regex(/^e\d+$/)
    .optional()
    .describe('An element from the last read of this app, such as e5.'),
  surface: z
    .enum(['menubar', 'menu', 'sheet', 'popover', 'alert'])
    .optional()
    .describe('read: this instead of the window.'),
  window: z
    .string()
    .max(64)
    .optional()
    .describe('read, screenshot: another window of the app, by the ID that read lists.'),
  text: z
    .string()
    .max(10_000)
    .optional()
    .describe('For set_value, type and select. For request_access, why you need it.'),
  key: z
    .string()
    .max(64)
    .optional()
    .describe(`press: such as return or ${IS_WINDOWS ? 'ctrl' : 'cmd'}+s.`),
  level: z
    .enum(COMPUTER_USE_LEVELS)
    .exclude(['ask'])
    .optional()
    .describe('request_access: the least level the task needs.'),
  direction: z.enum(['up', 'down', 'left', 'right']).optional(),
  amount: z.number().int().min(1).max(50).optional(),
};

export function createComputerUseMcpServer(computerUse: ComputerUse, chat: () => string) {
  return createSdkMcpServer({
    name: COMPUTER_USE_MCP_SERVER_NAME,
    version: '0.1.0',
    tools: [
      tool(
        COMPUTER_USE_TOOL,
        [
          IS_WINDOWS
            ? "Use the user's Windows apps. type, press, right_click, and clicks and scrolls an app does not support directly, bring it to the front and use the real keyboard and pointer, so the user may notice. Apps that run as administrator are out of reach."
            : "Use the user's Mac apps in the background, without moving their pointer.",
          'read lists what is in an app with refs; act on a ref, then read again. Prefer read to screenshot.',
          'set_value replaces a field; type inserts into the field that has focus.',
          'The user sets a level per app (read, click, full) and is asked about anything above it.',
          'request_access asks once for a level in an app and keeps it for later chats. Ask before a task with several steps in one app.',
          'For web pages use the DROIDEX browser instead.',
        ].join(' '),
        inputShape,
        safeTool(
          async ({ action, app, level, ...rest }: z.infer<z.ZodObject<typeof inputShape>>) => {
            if (action === 'apps') return computerUse.listForAgent();
            if (!app) throw new Error('app: needed for this action.');
            if (action === 'request_access') {
              if (!level) throw new Error('level: needed for request_access.');
              return computerUse.requestAccess(chat(), {
                app,
                level,
                reason: (rest.text ?? '').slice(0, 200),
              });
            }
            return computerUse.run(chat(), { action, app, ...rest });
          },
        ),
      ),
    ],
  });
}

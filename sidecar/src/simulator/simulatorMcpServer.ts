import { createSdkMcpServer, tool } from '@factory/droid-sdk/node';
import { z } from 'zod';
import { safeTool } from '../mcpToolUtils.js';
import {
  SIMULATOR_MCP_SERVER_NAME,
  SIMULATOR_RUN_TOOL,
  SIMULATOR_TOOL,
} from './simulatorPolicy.js';
import { PRESSABLE, SIMULATOR_ACTIONS } from './simulatorSteps.js';
import type { SimulatorTools } from './simulatorTools.js';

const TEXT_SIZES = [
  'extra-small',
  'small',
  'medium',
  'large',
  'extra-large',
  'extra-extra-large',
  'extra-extra-extra-large',
  'accessibility-medium',
  'accessibility-large',
  'accessibility-extra-large',
  'accessibility-extra-extra-large',
  'accessibility-extra-extra-extra-large',
] as const;

const ref = z.string().regex(/^e\d+$/);

const runShape = {
  scheme: z
    .string()
    .min(1)
    .max(255)
    .optional()
    .describe('Which app, when the project has several.'),
  app_path: z
    .string()
    .min(1)
    .max(4_096)
    .optional()
    .describe('A built .app for the simulator to open instead of building.'),
  wait: z.boolean().optional().describe('Go on waiting for the build under way.'),
};

const simulatorShape = {
  action: z.enum(SIMULATOR_ACTIONS),
  udid: z.string().max(64).optional().describe('boot, shutdown, attach: a simulator from devices.'),
  ref: ref.optional().describe('tap, swipe, point_out: an element from the last read, such as e5.'),
  x: z.number().optional().describe('tap, swipe: a point instead of a ref, in points.'),
  y: z.number().optional(),
  width: z
    .number()
    .positive()
    .optional()
    .describe('point_out: an area from x and y instead of a ref, in points.'),
  height: z.number().positive().optional(),
  to_ref: ref.optional().describe('swipe: where it ends.'),
  to_x: z.number().optional(),
  to_y: z.number().optional(),
  seconds: z
    .number()
    .min(0.1)
    .max(10)
    .optional()
    .describe('tap: how long to hold. swipe: how long it takes.'),
  text: z
    .string()
    .min(1)
    .max(5_000)
    .optional()
    .describe(
      'type: goes into the focused field. point_out: what to tell the user there, at most 140 characters.',
    ),
  key: z.enum(PRESSABLE).optional().describe('press'),
  appearance: z.enum(['light', 'dark']).optional(),
  size: z.enum(TEXT_SIZES).optional().describe('text_size: large is what a phone starts with.'),
  direction: z.enum(['left', 'right']).optional().describe('rotate'),
  url: z
    .string()
    .regex(/^[a-z][\w+.-]*:/i)
    .max(4_096)
    .optional()
    .describe('open_url: a web page or a deep link.'),
  then_read: z
    .boolean()
    .optional()
    .describe(
      'tap, swipe, type, press, rotate: also list what is on the screen once it has settled.',
    ),
};

export function createSimulatorMcpServer(simulator: SimulatorTools, chat: () => string) {
  return createSdkMcpServer({
    name: SIMULATOR_MCP_SERVER_NAME,
    version: '0.1.0',
    tools: [
      tool(
        SIMULATOR_RUN_TOOL,
        [
          "Build the project's iOS app and open it in the simulator the user sees, then return its screen.",
          'Use it and not xcodebuild or simctl: the user only sees an app that it opened, and it can tell which line of code each thing on the screen comes from.',
          'Picks and starts a simulator if none is attached. Run it again after you change the code.',
          'A long build answers before it is done: call again with wait: true.',
        ].join(' '),
        runShape,
        safeTool((call: z.infer<z.ZodObject<typeof runShape>>) => simulator.run(chat(), call)),
      ),
      tool(
        SIMULATOR_TOOL,
        [
          `Use the iOS simulator attached to this chat. ${SIMULATOR_RUN_TOOL} builds and opens the user’s app in it.`,
          'read lists what is on the screen with refs; screenshot also returns its picture.',
          'Tap and swipe by ref where there is one. Set then_read on a step to see what it came to.',
          'To scroll down, swipe up.',
          'point_out puts a short note on the screen for the user, who can answer it.',
        ].join(' '),
        simulatorShape,
        safeTool((call: z.infer<z.ZodObject<typeof simulatorShape>>) =>
          simulator.act(chat(), call),
        ),
      ),
    ],
  });
}

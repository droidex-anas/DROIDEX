import type {
  SimulatorBuildError,
  SimulatorDevice,
  SimulatorElement,
  SimulatorTarget,
} from '@droidex/protocol';
import type { ToolHandlerResult } from '../mcpToolUtils.js';
import type { SimulatorAnswer } from './desktopSimulatorChannel.js';

const MAX_TEXT_CHARS = 24_000;

/**
 * What an agent is told after a call: `said`, then the screen when one came back,
 * as the picture and in words for a model that sees none.
 */
export function answerWith(said: string, answer: SimulatorAnswer): ToolHandlerResult {
  const { picture } = answer;
  const text = [said, screenText(answer)].filter(Boolean).join('\n\n');
  if (!picture) return text;
  const { data, mimeType } = picture;
  return {
    content: [
      { type: 'text', text },
      { type: 'image', data, mimeType },
    ],
  };
}

/** The screen in words: whose it is, how big, and one line for each element. */
function screenText({ state, elements, picture, app }: SimulatorAnswer): string {
  if (!elements && !picture) return '';
  const { device, screen } = state;
  const shown = elements && (app ? `, showing ${app.name}` : ', showing the Home Screen');
  const scale = screen && picture && picture.width / screen.width;
  const about = [
    `${device ? deviceName(device) : 'The simulator'}${shown ?? ''}.`,
    screen && `The screen is ${String(screen.width)} by ${String(screen.height)} points.`,
    scale && `A point is ${scale.toFixed(2)} pixels of the picture.`,
  ];
  return [
    about.filter(Boolean).join(' '),
    elements ? cut(elements.map(elementText).join('\n')) : 'Its elements could not be read.',
  ].join('\n');
}

export const deviceName = ({ name, runtime }: Pick<SimulatorDevice, 'name' | 'runtime'>) =>
  `${name}, ${runtime}`;

/** What a step was aimed at, as people say it: its name on the screen, or where it is. */
export function targetName(target: SimulatorTarget, elements: SimulatorElement[] = []): string {
  if (!('ref' in target)) return `${String(target.x)}, ${String(target.y)}`;
  const element = elements.find(({ ref }) => ref === target.ref);
  if (!element) return target.ref;
  const name = element.label ?? element.identifier;
  return name ? JSON.stringify(name) : `${element.role} ${target.ref}`;
}

export function buildErrorText({ file, line, message }: SimulatorBuildError): string {
  const place = [file, line].filter((part) => part !== undefined).join(':');
  return place ? `${place}: ${message}` : message;
}

/** Such as `button "Save" [e5] at 16,80 size 120x44 (disabled)`. */
function elementText(element: SimulatorElement): string {
  const { ref, role, label, value, identifier, enabled, box, source } = element;
  const { x, y, width, height } = box;
  const [left, top, wide, tall] = [x, y, width, height].map(Math.round);
  return [
    role,
    label && JSON.stringify(label),
    value && value !== label && `= ${JSON.stringify(value)}`,
    `[${ref}]`,
    identifier && identifier !== label && `#${identifier}`,
    `at ${String(left)},${String(top)} size ${String(wide)}x${String(tall)}`,
    !enabled && '(disabled)',
    source && `from ${source.file}:${String(source.line)}`,
    source?.use && `used at ${source.use.file}:${String(source.use.line)}`,
  ]
    .filter(Boolean)
    .join(' ');
}

function cut(text: string): string {
  if (!text) return 'Nothing on it can be read.';
  return text.length > MAX_TEXT_CHARS
    ? `${text.slice(0, text.lastIndexOf('\n', MAX_TEXT_CHARS))}\n… cut here. Scroll to read the rest.`
    : text;
}

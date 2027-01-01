import type { DesignAnchor, DesignSelectionScreenshot } from './browser.js';

/** An iOS simulator on the user's Mac, as `simctl` lists it. */
export interface SimulatorDevice {
  udid: string;
  /** Such as `iPhone 18 Pro`. */
  name: string;
  /** Such as `iOS 27.2`. */
  runtime: string;
  family: 'iphone' | 'ipad';
  state: 'on' | 'starting' | 'off';
}

/** A device held upright, as Xcode draws it, and where on it a screen of its own is. In points. */
export interface SimulatorBody {
  /** A data URL. */
  image: string;
  width: number;
  height: number;
  /** `mask` is the shape of a screen that has round corners or a notch, as a data URL. */
  screen: SimulatorBox & { mask?: string };
}

/** Whether this Mac can show simulators, and what is missing when it cannot. */
export type SimulatorSupport =
  | { ok: true }
  | { ok: false; reason: 'mac' | 'no-xcode' | 'old-xcode' | 'setup' | 'no-ios' };

/** What a new simulator can be made of. */
export interface SimulatorChoices {
  types: { id: string; name: string }[];
  runtimes: { id: string; name: string }[];
}

export type SimulatorInput =
  /** One finger. `x` and `y` run from 0 to 1 across the screen as it is shown. */
  | { type: 'touch'; phase: 'begin' | 'move' | 'end'; x: number; y: number }
  /** A key by its USB usage, for keys that type nothing, such as Delete and the arrows. */
  | { type: 'key'; phase: 'down' | 'up'; usage: number }
  | { type: 'text'; text: string }
  | { type: 'button'; name: 'home' | 'lock' }
  | { type: 'rotate'; direction: 'left' | 'right' };

/** A box on the screen, in the app's points. */
export interface SimulatorBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where a view on the screen comes from in the user's code. */
export interface SimulatorSource {
  confidence: 'exact' | 'likely';
  /** From the project's folder. */
  file: string;
  line: number;
  /** The source line itself. */
  text: string;
  /** The type the line is in. */
  component: string;
  /** For a reused component, the line inside it. Changing that one changes every use. */
  definition?: { file: string; line: number };
  /** For a line inside reused code, the place that this one was made for. */
  use?: { file: string; line: number };
  /** The views around it, nearest first. */
  enclosing: { name: string; file: string; line: number }[];
}

export interface SimulatorElement {
  /** Such as `e12`. Good until the screen is read again. */
  ref: string;
  role: string;
  label?: string;
  value?: string;
  identifier?: string;
  enabled: boolean;
  box: SimulatorBox;
  source?: SimulatorSource;
}

export interface SimulatorApp {
  name: string;
  bundleId: string;
}

export type SimulatorRun =
  | { state: 'building'; scheme: string; seconds: number }
  /** The project has several apps, and nobody has said which. */
  | { state: 'choose'; schemes: string[] }
  | { state: 'running'; app: SimulatorApp; traced: boolean }
  | { state: 'failed'; errors: SimulatorBuildError[] }
  | { state: 'cancelled' };

export interface SimulatorBuildError {
  file?: string;
  line?: number;
  message: string;
}

/** An agent's note on the screen, for the user. */
export interface SimulatorNote {
  id: string;
  text: string;
  /** In points of the screen as it is shown. */
  box: SimulatorBox;
  /** What it is on, unless it is on an area. */
  element?: SimulatorElement;
}

/** One chat's simulator, as the pane and the agent's card show it. */
export interface SimulatorState {
  appSessionId: string;
  device?: SimulatorDevice;
  phase: 'none' | 'starting' | 'connecting' | 'live' | 'reconnecting' | 'lost' | 'off';
  /**
   * In points, as it is shown. The video always comes as if the device were held
   * upright, and has to be turned clockwise by this many degrees.
   */
  screen?: { width: number; height: number; turn: 0 | 90 | 180 | 270 };
  /** `device-hub` while Apple's Device Hub holds the simulator's touch and keys. */
  input: 'ok' | 'device-hub';
  run?: SimulatorRun;
  /** The app that starting it again goes back to, while it is off. */
  reopens?: SimulatorApp;
  /** What the agent points at, oldest first. */
  notes?: SimulatorNote[];
  /** Grows each time an agent runs or attaches one, so that the pane opens for it once. */
  agentOpened: number;
}

export interface ListedSimulator extends SimulatorDevice {
  /** The chat that has it. */
  usedBy?: string;
  /** Its apps stand still until somebody uses it. */
  isAsleep?: boolean;
}

/** Why an attach was refused: the device is in another chat. */
export interface SimulatorInUse {
  inUseBy: string;
}

/**
 * The chats whose agent has a turn, and whether it waits there for the user's answer. While
 * it works, the chat's simulator sleeps later and is not shut down. Another agent may take
 * one from a chat that is not among these, so that no second one starts.
 */
export type SimulatorAgents = Record<string, 'working' | 'waiting'>;

/** What the sidecar tells the desktop app, which decides when a simulator sleeps. */
export type SimulatorNews =
  | { type: 'simulator.agents'; agents: SimulatorAgents }
  /** A chat's agent starts a command that may use its simulator without DROIDEX's tools. */
  | { type: 'simulator.used'; appSessionId: string };

/** What an agent's tools ask of the desktop app, for one chat. */
export type SimulatorRequest =
  | { action: 'support' }
  | { action: 'devices' }
  | { action: 'attach'; udid?: string }
  | { action: 'detach' }
  | { action: 'boot'; udid: string }
  | { action: 'shutdown'; udid: string }
  | { action: 'run'; folder: string; scheme?: string; appPath?: string }
  /** How the agent's last run went, or no run when it has already heard. */
  | { action: 'wait' }
  | { action: 'stop' }
  | { action: 'read' }
  | { action: 'screenshot' }
  /** The picture that goes with the user's prompt, or none when no simulator is showing. */
  | { action: 'prompt_picture' }
  | { action: 'input'; steps: SimulatorInput[]; thenRead: boolean }
  /** A tap or a drag from an element of the last read or a point, in points. */
  | {
      action: 'touch';
      from: SimulatorTarget;
      to?: SimulatorTarget;
      seconds?: number;
      thenRead: boolean;
    }
  | { action: 'appearance'; appearance: 'light' | 'dark' }
  | { action: 'text_size'; size: string }
  | { action: 'open_url'; url: string }
  /** Puts a note for the user on an element of the last read or on an area, in points. */
  | { action: 'point_out'; at: { ref: string } | { area: SimulatorBox }; text: string };

export type SimulatorTarget = { ref: string } | { x: number; y: number };

export interface SimulatorPicture {
  /** Base64. */
  data: string;
  mimeType: 'image/jpeg';
  width: number;
  height: number;
}

/** What a request came to. Each action fills in what it is about. */
export type SimulatorResult =
  | {
      ok: true;
      state: SimulatorState;
      support?: SimulatorSupport;
      devices?: ListedSimulator[];
      run?: SimulatorRun;
      elements?: SimulatorElement[];
      picture?: SimulatorPicture;
      app?: SimulatorApp;
    }
  | { ok: false; error: string };

/** A mark on a simulator's screen. */
export interface SimulatorReference {
  kind: 'simulator';
  id: string;
  anchor: DesignAnchor; // number, label, box in points, strokes
  device: { name: string; runtime: string };
  app: { name: string; bundleId: string };
  screen: { width: number; height: number };
  element?: Pick<SimulatorElement, 'role' | 'label' | 'value' | 'identifier'>;
  source?: SimulatorSource;
  candidates: SimulatorSource[];
  screenshot?: DesignSelectionScreenshot;
  createdAt?: string;
}

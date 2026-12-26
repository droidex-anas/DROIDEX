/** How long the computer stays awake once nobody works, for what comes next: checks of a pull request, or Home's next turn. */
const LINGER_MS = 30 * 60_000;

/** Keeps the computer awake while Home or an agent of Bot's works, since they all stand still while it sleeps. */
export class AwakeWhileWorking {
  private isAwake = false;
  private letGo?: ReturnType<typeof setTimeout>;

  constructor(private readonly keepAwake: (isOn: boolean) => void) {}

  note(isWorking: boolean): void {
    if (isWorking) {
      this.stop();
      this.set(true);
    } else if (this.isAwake && !this.letGo) {
      this.letGo = setTimeout(() => {
        this.letGo = undefined;
        this.set(false);
      }, LINGER_MS);
      this.letGo.unref();
    }
  }

  stop(): void {
    clearTimeout(this.letGo);
    this.letGo = undefined;
  }

  private set(isOn: boolean): void {
    if (this.isAwake === isOn) return;
    this.isAwake = isOn;
    this.keepAwake(isOn);
  }
}

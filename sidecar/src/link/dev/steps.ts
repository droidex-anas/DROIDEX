// What the checks are made of.
export class Steps {
  failed = 0;
  report(what: string, ok: boolean, detail = ''): void {
    if (!ok) this.failed++;
    console.log(`${ok ? 'ok   ' : 'WRONG'} ${what}${ok || !detail ? '' : `\n      ${detail}`}`);
  }
}

/** PCs tell each other in the background, which takes a moment. */
export async function soon(test: () => boolean | Promise<boolean>): Promise<boolean> {
  for (let tries = 0; tries < 50; tries++) {
    if (await test()) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

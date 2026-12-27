import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
// What a model sees of a picture, and enough for the user.
const LONGEST_SIDE = 1200;
const QUALITY = 0.8;

/** A JPEG of the screen, as it is shown. */
export async function takePicture(capture, turn) {
  const { data, width, height } = await capture.thumbnailJpeg(LONGEST_SIDE, QUALITY);
  if (turn === 0) return { data, width, height };
  const isSideways = turn !== 180;
  return {
    data: await turnClockwise(data, turn),
    width: isSideways ? height : width,
    height: isSideways ? width : height,
  };
}

async function turnClockwise(jpeg, degrees) {
  const folder = await mkdtemp(join(tmpdir(), 'droidex-simulator-'));
  try {
    const file = join(folder, 'screen.jpg');
    await writeFile(file, jpeg);
    await execute('/usr/bin/sips', ['--rotate', String(degrees), file]);
    return await readFile(file);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

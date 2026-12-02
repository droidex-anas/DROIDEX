const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/* One stable identity per app profile, shared by the Electron host and its
   sidecar. Temporary-worktree markers carry it so that only the owning
   instance may clean a checkout or admit new work into it: two instances
   sharing a repository must never delete one another's work in flight. */

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isInstanceId(value) {
  return UUID_SHAPE.test(value);
}

function identityFile() {
  const override = process.env.DROIDEX_USER_DATA_DIR;
  const base =
    override && override.trim()
      ? override
      : path.join(os.homedir(), 'Library', 'Application Support', 'DROIDEX');
  return { base, file: path.join(base, 'instance-id') };
}

let cached;

function instanceIdentity() {
  if (cached) return cached;
  const { base, file } = identityFile();
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (isInstanceId(existing)) return (cached = existing);
  } catch {
    // First boot for this profile: create it below.
  }
  try {
    fs.mkdirSync(base, { recursive: true });
    const tmp = path.join(base, `.instance-id-${process.pid}-${crypto.randomUUID()}`);
    fs.writeFileSync(tmp, `${crypto.randomUUID()}\n`);
    try {
      // A hard link fails atomically when a concurrent creator got here first,
      // so the winner's identity is never clobbered.
      fs.linkSync(tmp, file);
    } catch {
      // Another creator won, or the filesystem cannot link; the re-read decides.
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      // Best effort scratch cleanup.
    }
  } catch {
    // The profile directory is unwritable; the fallback below owns nothing.
  }
  try {
    const winner = fs.readFileSync(file, 'utf8').trim();
    if (isInstanceId(winner)) return (cached = winner);
  } catch {
    // Fall through to the conservative fallback.
  }
  // A random identity matches no marker: this instance cleans nothing foreign
  // and nothing it marks is mistaken for another instance's, which fails safe.
  return (cached = crypto.randomUUID());
}

module.exports = { instanceIdentity, isInstanceId };

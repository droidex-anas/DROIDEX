const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { run, tryRun, sanitizeGitError } = require('./gitCommand.cjs');
const {
  expandHome,
  isWithin,
  repoRootOf,
  cachedRead,
  invalidateReads,
} = require('./gitRepository.cjs');
const { rememberBase, resolvesToCommit, worktreeCleanupSafety } = require('./gitEnvironment.cjs');
const { validBranchName } = require('./gitBranches.cjs');
const { instanceIdentity, isInstanceId } = require('./instanceIdentity.cjs');

const WORKTREE_ADD_TIMEOUT = 45000;

const TEMPORARY_WORKTREE_MARKER = 'droidex-temporary';

async function temporaryMarkerPath(worktreePath) {
  try {
    const pointer = await fsp.readFile(path.join(worktreePath, '.git'), 'utf8');
    const line = pointer.split(/\r?\n/).find((entry) => entry.startsWith('gitdir:'));
    if (!line) return null;
    const gitdir = path.resolve(worktreePath, line.slice('gitdir:'.length).trim());
    return path.join(gitdir, TEMPORARY_WORKTREE_MARKER);
  } catch {
    return null;
  }
}

async function markTemporaryWorktree(worktreePath) {
  const marker = await temporaryMarkerPath(worktreePath);
  if (!marker) return;
  try {
    await fsp.writeFile(marker, `${instanceIdentity()}\n`, { flag: 'wx' });
  } catch {
    // A missing marker only means cleanup refuses implicit ownership later.
  }
}

async function readTemporaryWorktreeMarker(worktreePath) {
  const marker = await temporaryMarkerPath(worktreePath);
  if (!marker) return null;
  try {
    const [stat, content] = await Promise.all([fsp.stat(marker), fsp.readFile(marker, 'utf8')]);
    return { stat, owner: content.trim() };
  } catch {
    return null;
  }
}

function parseWorktrees(stdout, currentRoot, separator) {
  const blocks = String(stdout || '')
    .split(separator + separator)
    .filter(Boolean);
  return blocks.map((block, index) => {
    const entry = {
      path: null,
      head: null,
      branch: null,
      bare: false,
      detached: false,
      locked: false,
      isMain: index === 0,
      isCurrent: false,
    };
    for (const line of block.split(separator)) {
      if (line.startsWith('worktree ')) entry.path = line.slice('worktree '.length);
      else if (line.startsWith('HEAD '))
        entry.head = line.slice('HEAD '.length).trim().slice(0, 12);
      else if (line.startsWith('branch '))
        entry.branch = line.slice('branch '.length).replace('refs/heads/', '').trim();
      else if (line === 'bare') entry.bare = true;
      else if (line === 'detached') entry.detached = true;
      else if (line.startsWith('locked')) entry.locked = true;
    }
    if (entry.path && currentRoot && path.resolve(entry.path) === path.resolve(currentRoot))
      entry.isCurrent = true;
    return entry;
  });
}

async function annotateTemporaryWorktrees(entries) {
  await Promise.all(
    entries.map(async (entry) => {
      const marker =
        entry.detached && entry.path ? await readTemporaryWorktreeMarker(entry.path) : null;
      // Only markers this instance owns make the worktree a cleanup candidate
      // here: foreign-owned checkouts are invisible to the scan, and markers
      // without a valid owner are never implicitly owned by anyone.
      entry.droidexTemporary = marker?.owner === instanceIdentity();
      if (entry.droidexTemporary) entry.droidexTemporaryCreatedAt = marker.stat.mtimeMs;
    }),
  );
  return entries;
}

async function worktrees(dir, { live = false } = {}) {
  const root = await repoRootOf(dir);
  if (!root) return [];
  const read = async () => {
    try {
      const out = await run(root, ['worktree', 'list', '--porcelain', '-z']);
      return annotateTemporaryWorktrees(parseWorktrees(out, root, '\0'));
    } catch (error) {
      if (error.code !== 129) return [];
      // Git < 2.36 lacks NUL-framed worktree listings; drop this fallback once DROIDEX requires Git 2.36+.
      const out = await tryRun(root, ['worktree', 'list', '--porcelain']);
      return annotateTemporaryWorktrees(parseWorktrees(out, root, '\n'));
    }
  };
  if (live) return read();
  return cachedRead(root, 'worktrees', read);
}

function sanitizeSegment(value) {
  return String(value || '')
    .replace(/[^\w.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function defaultWorktreeLocation(root, branch) {
  return path.join(root, '.worktrees', sanitizeSegment(branch) || 'worktree');
}

function detachedWorktreeLocation(root, name) {
  return path.join(defaultWorktreeLocation(root, name), path.basename(root));
}

// Default worktrees live under `<repo>/.worktrees`. Add that path to the repo's
// local exclude file (not a tracked `.gitignore`) so creating one does not leave
// the original checkout dirty and trip the dirty-tree guards / status counts.
async function ensureDefaultWorktreeIgnored(root) {
  try {
    const rel = await tryRun(root, ['rev-parse', '--git-common-dir']);
    if (!rel) return;
    const excludePath = path.join(path.resolve(root, rel), 'info', 'exclude');
    let contents = '';
    try {
      contents = await fsp.readFile(excludePath, 'utf8');
    } catch {
      // exclude file may not exist yet
    }
    if (/^\/?\.worktrees\/?$/m.test(contents)) return;
    await fsp.mkdir(path.dirname(excludePath), { recursive: true });
    const prefix = contents && !contents.endsWith('\n') ? '\n' : '';
    await fsp.appendFile(excludePath, `${prefix}/.worktrees/\n`);
  } catch {
    // best effort: never block worktree creation on the ignore write
  }
}

// A custom worktree location is user-typed, so keep it inside places a checkout
// plausibly lives: the repo itself, its parent (sibling worktrees), or the home
// directory. Anything else (e.g. /etc, /tmp planted by a hostile renderer) is
// rejected, as is nesting inside the .git dir where it would corrupt the repo.
function allowedWorktreeTarget(root, target) {
  const resolved = path.resolve(target);
  if (isWithin(path.join(root, '.git'), resolved)) return false;
  return (
    isWithin(root, resolved) ||
    isWithin(path.dirname(root), resolved) ||
    isWithin(os.homedir(), resolved)
  );
}

async function createWorktree(dir, options = {}) {
  const root = await repoRootOf(dir);
  if (!root) return { ok: false, reason: 'not_a_repo' };
  const detached = options.detached === true;
  const branch = options.branch;
  const base = options.base;
  const newBranch = options.newBranch ?? false;
  const location = options.location;
  const worktreeName = detached ? sanitizeSegment(options.name) : branch;
  if (detached) {
    if (!worktreeName || worktreeName === '.' || worktreeName === '..')
      return { ok: false, reason: 'invalid_name', message: 'Invalid worktree name' };
    if (!(await resolvesToCommit(root, base)))
      return { ok: false, reason: 'invalid_name', message: `Invalid base ref "${base ?? ''}"` };
  } else if (!validBranchName(branch)) {
    return { ok: false, reason: 'invalid_name', message: `Invalid branch name "${branch ?? ''}"` };
  }
  // A relative custom location must resolve against the repo root (where git
  // creates it), not the Electron process cwd — otherwise the existence check,
  // the actual creation, and the returned path could all refer to different
  // directories, missing collisions and starting the chat at the wrong cwd.
  let target = location
    ? path.resolve(root, expandHome(location))
    : detached
      ? detachedWorktreeLocation(root, worktreeName)
      : defaultWorktreeLocation(root, worktreeName);
  if (location) {
    if (!allowedWorktreeTarget(root, target))
      return {
        ok: false,
        reason: 'invalid_location',
        message: 'Worktree location must be inside the repo, next to it, or in your home folder',
      };
    if (fs.existsSync(target)) return { ok: false, reason: 'exists', path: target };
  } else {
    // Default-location worktrees auto-suffix so a second worktree for the same
    // branch (or a leftover directory) never collides — keeps the flow workable.
    for (let n = 2; fs.existsSync(target); n++) {
      target = detached
        ? detachedWorktreeLocation(root, `${worktreeName}-${String(n)}`)
        : `${defaultWorktreeLocation(root, worktreeName)}-${String(n)}`;
    }
  }
  try {
    // Ignore `.worktrees/` whenever the target lives there, even if the caller
    // passed the default path explicitly as `location` — otherwise it would
    // surface as untracked in the original checkout.
    const defaultRoot = path.join(root, '.worktrees') + path.sep;
    if (path.resolve(target).startsWith(defaultRoot)) await ensureDefaultWorktreeIgnored(root);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    // Only fork a new worktree branch from a base that resolves to a commit
    // (mirrors createBranch); an unborn base ref would fail.
    const baseRef = newBranch && (await resolvesToCommit(root, base)) ? base : null;
    // `--` ends option parsing so a user-editable target path (e.g. a relative
    // `-wt`) or ref can never be read as a git option.
    const args = detached
      ? ['worktree', 'add', '--detach', '--', target, base]
      : newBranch
        ? ['worktree', 'add', '-b', branch, '--', target, ...(baseRef ? [baseRef] : [])]
        : ['worktree', 'add', '--', target, branch];
    await run(root, args, { timeout: WORKTREE_ADD_TIMEOUT });
    if (newBranch) await rememberBase(root, branch, baseRef);
    // When forking from a remote-tracking ref (e.g. `upstream/foo`), set up
    // upstream tracking so push/pull targets the right remote without manual
    // configuration. `git worktree add -b` doesn't do this automatically.
    if (newBranch && baseRef) {
      try {
        // tryRun never throws, so gate on its result: only a real
        // remote-tracking ref should become the new branch's upstream.
        const isRemoteRef = await tryRun(root, [
          'rev-parse',
          '--verify',
          `refs/remotes/${baseRef}`,
        ]);
        if (isRemoteRef) await run(root, ['branch', '--set-upstream-to', baseRef, '--', branch]);
      } catch {
        // upstream config failed; worktree is usable without it
      }
    }
    if (detached) await markTemporaryWorktree(target);
    invalidateReads(root);
    return detached ? { ok: true, path: target } : { ok: true, path: target, branch };
  } catch (err) {
    return { ok: false, reason: 'git_error', message: sanitizeGitError(err.message) };
  }
}

async function removeWorktree(
  dir,
  { path: target, force = false, deleteBranch = false } = {},
  beforeRemove,
  checkProcesses,
) {
  const root = await repoRootOf(dir);
  if (!root) return { ok: false, reason: 'not_a_repo' };
  if (!target)
    return { ok: false, reason: 'invalid_worktree', message: 'No worktree path specified' };
  // Resolve the target against the repo root (matching how createWorktree
  // resolves relative locations) and validate it is a registered linked
  // worktree — never the main worktree — so a compromised renderer cannot
  // remove arbitrary directories or wipe the primary checkout.
  const resolvedTarget = path.resolve(root, expandHome(target));
  const registered = await worktrees(root);
  const match = registered.find((wt) => wt.path && path.resolve(wt.path) === resolvedTarget);
  if (!match)
    return {
      ok: false,
      reason: 'invalid_worktree',
      message: 'Path is not a registered worktree of this repository',
    };
  if (match.isMain)
    return {
      ok: false,
      reason: 'invalid_worktree',
      message: 'Cannot remove the main worktree',
    };
  try {
    if (checkProcesses && !(await checkProcesses())) return { ok: false, reason: 'unsafe' };
    beforeRemove?.();
    await run(root, ['worktree', 'remove', ...(force ? ['--force'] : []), '--', resolvedTarget], {
      killSignal: 'SIGKILL',
    });
    invalidateReads(root);
    if (!deleteBranch || !match.branch) return { ok: true, branch: match.branch };
    try {
      // `-d` is intentionally non-forcing: Git refuses to delete a branch that
      // is not merged into the main checkout's current branch.
      await run(root, ['branch', '-d', '--', match.branch]);
      invalidateReads(root);
      return { ok: true, branch: match.branch, branchDeleted: true };
    } catch (err) {
      return {
        ok: true,
        branch: match.branch,
        branchDeleted: false,
        message: `Worktree removed, but branch was kept: ${sanitizeGitError(err.message)}`,
      };
    }
  } catch (err) {
    return { ok: false, reason: 'git_error', message: sanitizeGitError(err.message) };
  }
}

// The sidecar supplies the final fence: no async work may separate admission
// commit from spawning Git. These Node-only helpers are bundled into the sidecar.
async function removeTemporaryWorktree(dir, target, beforeRemove, checkProcesses) {
  const [registered, safety] = await Promise.all([
    worktrees(dir, { live: true }),
    worktreeCleanupSafety(target),
  ]);
  const match = registered.find((entry) => entry.path === target);
  if (
    !match ||
    match.isMain ||
    match.bare ||
    match.locked ||
    !match.detached ||
    !match.droidexTemporary
  )
    return { ok: false, reason: 'unsafe' };
  if (!safety.clean || !safety.integrated || !['none', 'disposable'].includes(safety.ignoredFiles))
    return { ok: false, reason: 'unsafe' };
  // Deletion authority and admission fencing enforce one shape invariant:
  // exactly `<root>/.worktrees/<name>/<repo-basename>`. A custom location that
  // merely carries a `.worktrees` segment — or sits outside the shape entirely
  // — can never be both removable and unfenced. Canonicalize because admission
  // compares canonical paths.
  const realTarget = await fsp.realpath(target).catch(() => null);
  if (!realTarget || !isManagedTemporaryCheckoutRoot(realTarget))
    return { ok: false, reason: 'unsafe' };
  return removeWorktree(dir, { path: target, force: false }, beforeRemove, checkProcesses);
}

// True when the path is exactly a managed temporary checkout root:
// `<root>/.worktrees/<name>/<repo-basename>`. Deletion and admission enforce
// this one invariant together, so no path can be removable yet unfenced.
function isManagedTemporaryCheckoutRoot(target) {
  const parts = target.split(/[\\/]/);
  const index = parts.lastIndexOf('.worktrees');
  return (
    index >= 1 &&
    parts.length === index + 3 &&
    Boolean(parts[index + 1]) &&
    parts[index + 2] === parts[index - 1]
  );
}

// The checkout root of a managed temporary worktree containing this cwd, derived
// syntactically from the `<root>/.worktrees/<name>/<repo>` shape. The last
// `.worktrees` segment wins so nested checkouts resolve to their own root.
function managedCheckoutRoot(cwd) {
  const parts = cwd.split(/[\\/]/);
  const index = parts.lastIndexOf('.worktrees');
  if (index < 0 || parts.length < index + 3 || !parts[index + 1] || !parts[index + 2]) return null;
  return parts.slice(0, index + 3).join('/');
}

// The owning instance of a checkout's temporary marker, or null when there is
// no valid owner: ownerless markers are never auto-cleaned, so admitting work
// beside them is safe. Synchronous because admission cannot await.
// What the checkout's metadata proves about ownership. 'detached-metadata'
// means the .git pointer is unreadable while the checkout root still exists:
// Git unlinks that pointer during recursive deletion, so the checkout may be
// disappearing underneath any work admitted into it.
function temporaryWorktreeOwnershipSync(checkoutRoot) {
  let pointer;
  try {
    pointer = fs.readFileSync(path.join(checkoutRoot, '.git'), 'utf8');
  } catch {
    return { state: 'detached-metadata' };
  }
  const line = pointer.split(/\r?\n/).find((entry) => entry.startsWith('gitdir:'));
  if (!line) return { state: 'detached-metadata' };
  const gitdir = path.resolve(checkoutRoot, line.slice('gitdir:'.length).trim());
  let owner;
  try {
    owner = fs.readFileSync(path.join(gitdir, TEMPORARY_WORKTREE_MARKER), 'utf8').trim();
  } catch {
    return { state: 'unmarked' };
  }
  return isInstanceId(owner) ? { state: 'owned', owner } : { state: 'ownerless' };
}

// The owning instance of a checkout's temporary marker, or null when there is
// no valid owner: ownerless markers are never auto-cleaned, so admitting work
// beside them is safe. Synchronous because admission cannot await.
function temporaryWorktreeOwnerSync(checkoutRoot) {
  const ownership = temporaryWorktreeOwnershipSync(checkoutRoot);
  return ownership.state === 'owned' ? ownership.owner : null;
}

// True when this cwd belongs to a temporary worktree another instance owns.
// Ownerless markers are never auto-cleaned, so work beside them is safe; a
// foreign owner means the owning instance may delete the checkout at any time
// and nothing here may pin, scan or otherwise race that removal.
function foreignOwnedTemporaryWorktree(cwd) {
  const root = managedCheckoutRoot(cwd);
  if (!root) return false;
  const owner = temporaryWorktreeOwnerSync(root);
  return owner !== null && owner !== instanceIdentity();
}

// True when opening work in this cwd could race a deletion the shape cannot
// rule out. A foreign owner may delete the checkout at any moment, and a
// checkout whose metadata is already unreadable may be disappearing under
// deletion right now: refusal must be continuous from the owning instance's
// commit until the tree is gone.
//
// Shape alone cannot decide which directory is the checkout: permanent named
// worktrees live at `.worktrees/<name>` while temporary ones live at
// `.worktrees/<name>/<repo>`, and a permanent checkout can hold a subfolder
// named after the repository. Git resolves this by walking up to the nearest
// `.git`, so the probe does the same: the first metadata found anchoring the
// cwd is authoritative. Only when no `.git` exists anywhere inside the
// worktree subtree does a matching temporary boundary mean deletion or
// corruption in progress. Unmarked and ownerless checkouts are never
// auto-cleaned, so those open, and a missing tree cannot be a target at all.
function temporaryWorktreeAdmissionBlocked(cwd) {
  const parts = cwd.split(/[\\/]/);
  const first = parts.indexOf('.worktrees');
  if (first < 1 || parts.length < first + 2) return false;
  // Every `.worktrees` occurrence can form a temporary boundary, and each is
  // evaluated independently: deeper noise directories named `.worktrees` must
  // not discard the enclosing checkout's ownership, and an anchor outside a
  // boundary's own region cannot prove that boundary is plain content — a
  // nested temporary's deletion unlinks only its own `.git`.
  for (
    let index = first;
    index !== -1 && index < parts.length - 1;
    index = parts.indexOf('.worktrees', index + 1)
  ) {
    if (parts.length < index + 3 || parts[index + 2] !== parts[index - 1] || !parts[index + 1])
      continue;
    const boundary = parts.slice(0, index + 3).join('/');
    let anchored = false;
    // The scan reaches the boundary's `<name>` directory but no higher: a
    // checkout at or inside it (the permanent-collision case) anchors the
    // boundary as content, while anything shallower governs another region.
    for (let depth = parts.length; depth > index + 1; depth -= 1) {
      const dir = parts.slice(0, depth).join('/');
      if (!fs.existsSync(dir)) continue;
      let metadata;
      try {
        metadata = fs.lstatSync(path.join(dir, '.git'));
      } catch {
        continue;
      }
      // A `.git` directory belongs to an independent nested repository, not a
      // worktree pointer; the walk continues to the checkout that anchors it.
      if (!metadata.isFile()) continue;
      const ownership = temporaryWorktreeOwnershipSync(dir);
      if (ownership.state === 'detached-metadata') return true;
      if (ownership.state === 'owned' && ownership.owner !== instanceIdentity()) return true;
      anchored = true;
      // Safe anchors legitimize their own subtree, but a shallower anchor
      // inside this region could still be foreign, so the scan continues.
    }
    // No usable anchor inside this boundary's region: a live temporary
    // boundary without metadata is deletion or corruption in progress. A
    // missing tree cannot be a target, so deeper occurrences decide.
    if (!anchored && fs.existsSync(boundary)) return true;
  }
  return false;
}

module.exports = {
  worktrees,
  isManagedTemporaryCheckoutRoot,
  managedCheckoutRoot,
  temporaryWorktreeOwnerSync,
  foreignOwnedTemporaryWorktree,
  temporaryWorktreeAdmissionBlocked,
  temporaryWorktreeOwnershipSync,
  sanitizeSegment,
  allowedWorktreeTarget,
  createWorktree,
  removeWorktree,
  removeTemporaryWorktree,
};

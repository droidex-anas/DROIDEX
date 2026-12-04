/**
 * Process-local attachment references. Manifest refs can survive a restart, but
 * only this map proves that a composer or Remote window alive right now uses one.
 * Kept electron-free for plain-Node tests.
 */

// Live references are process-local. Manifest refs can survive a restart, but
// only this map proves that a composer/Remote window alive right now uses one.
const liveRefs = new Map();

// A state object is the GC-able token for one owner generation. It exists only
// while a save from that generation is in flight, so teardown cannot leave a
// permanent registry of every renderer or Remote connection behind.
const ownerStates = new Map();

function liveStore(storeDir) {
  let found = liveRefs.get(storeDir);
  if (!found) {
    found = new Map();
    liveRefs.set(storeDir, found);
  }
  return found;
}

function liveCount(storeDir, name) {
  const owners = liveRefs.get(storeDir)?.get(name);
  if (!owners) return 0;
  let total = 0;
  for (const count of owners.values()) total += count;
  return total;
}

function ownerStateForSave(storeDir, owner) {
  let owners = ownerStates.get(storeDir);
  if (!owners) {
    owners = new Map();
    ownerStates.set(storeDir, owners);
  }
  let state = owners.get(owner);
  if (!state) {
    state = { pendingSaves: 0, retired: false };
    owners.set(owner, state);
  }
  return state;
}

async function trackLiveSave(storeDir, owner, operation) {
  const state = ownerStateForSave(storeDir, owner);
  state.pendingSaves += 1;
  try {
    return await operation(state);
  } finally {
    state.pendingSaves -= 1;
    if (state.pendingSaves === 0) {
      const owners = ownerStates.get(storeDir);
      owners?.delete(owner);
      if (owners?.size === 0) ownerStates.delete(storeDir);
    }
  }
}

function addLiveRef(storeDir, name, owner) {
  if (ownerStates.get(storeDir)?.get(owner)?.retired) return;
  const objects = liveStore(storeDir);
  let owners = objects.get(name);
  if (!owners) {
    owners = new Map();
    objects.set(name, owners);
  }
  owners.set(owner, (owners.get(owner) ?? 0) + 1);
}

function removeLiveRef(storeDir, name, owner, count = 1) {
  const owners = liveRefs.get(storeDir)?.get(name);
  if (!owners) return 0;
  const owned = owners.get(owner) ?? 0;
  const removed = Math.min(owned, count);
  if (removed === 0) return 0;
  if (owned === removed) owners.delete(owner);
  else owners.set(owner, owned - removed);
  if (owners.size === 0) liveRefs.get(storeDir)?.delete(name);
  return removed;
}

function releaseLiveOwner(storeDir, owner) {
  const state = ownerStates.get(storeDir)?.get(owner);
  if (state) state.retired = true;
  const objects = liveRefs.get(storeDir);
  const released = new Map();
  if (!objects) return released;
  for (const [name, owners] of objects) {
    const count = owners.get(owner) ?? 0;
    if (count > 0) released.set(name, count);
  }
  return released;
}

function clearReleasedLiveRefs(storeDir, released, owner) {
  for (const [name, count] of released) removeLiveRef(storeDir, name, owner, count);
}

module.exports = {
  addLiveRef,
  clearReleasedLiveRefs,
  liveCount,
  releaseLiveOwner,
  removeLiveRef,
  trackLiveSave,
};

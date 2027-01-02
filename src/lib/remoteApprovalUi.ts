import { useSyncExternalStore } from 'react';

// An approval closed without a decision stays pending, a phone's request and a
// waiting computer alike: the dialog does not pop back open for it, and the
// Devices card offers it again through its Review button. Dismissal is per id
// and only ever client memory.
const dismissed = new Set<string>();
let pcHolds = 0;
const listeners = new Set<() => void>();
let version = 0;

function emit() {
  version++;
  for (const listener of listeners) listener();
}

export function dismissRemoteApproval(id: string) {
  if (dismissed.has(id)) return;
  dismissed.add(id);
  emit();
}

export function reviewRemoteApproval(id: string) {
  if (!dismissed.delete(id)) return;
  emit();
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

/** Keeps a waiting computer's question from popping up while a dialog asks it itself. */
export function holdPcApprovals() {
  pcHolds++;
  emit();
  return () => {
    pcHolds--;
    emit();
  };
}

export function usePcApprovalsHeld(): boolean {
  return useSyncExternalStore(subscribe, () => pcHolds > 0);
}

export function useRemoteApprovalDismissed(): (id: string) => boolean {
  useSyncExternalStore(subscribe, () => version);
  return (id) => dismissed.has(id);
}

export type RemoteApprovalDevice = 'phone' | 'tablet' | 'computer';

interface RemoteApprovalView {
  /** The device as its browser named itself, such as "Safari on iPhone (iOS 19)". */
  name: string;
  device: RemoteApprovalDevice;
  facts: { label: string; value: string }[];
}

export function deviceKind(name: string): RemoteApprovalDevice {
  if (name.includes('iPad')) return 'tablet';
  if (/iPhone|Android/.test(name)) return 'phone';
  return 'computer';
}

/**
 * Reads the laptop's approval request, worded "Approve <device>?" with the
 * detail "Device <id> · <trust>", into the parts the dialog lays out. Wording
 * it does not know is shown as it came.
 */
export function remoteApprovalView(request: { title: string; detail: string }): RemoteApprovalView {
  const name = /^Approve (.+)\?$/.exec(request.title)?.[1] ?? request.title;
  const detail = /^Device (\S+) · (.+)$/.exec(request.detail);
  return {
    name,
    device: deviceKind(name),
    facts: detail
      ? [
          { label: 'Device ID', value: detail[1] },
          { label: 'Trusted for', value: detail[2] },
        ]
      : [{ label: 'Request', value: request.detail }],
  };
}

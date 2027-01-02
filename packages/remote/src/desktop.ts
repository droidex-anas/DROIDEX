export interface RemoteProfile {
  displayName: string;
  username: string;
  /** A small square picture as a data URL (`isProfilePhoto`). Without one the pixel avatar stands in. */
  photo?: string;
}
export type TrustDays = 0 | 1 | 7 | 30;
export interface RemoteDevice {
  id: string;
  name: string;
  publicKey: JsonWebKey;
  expiresAt: number;
  lastSeenAt: number;
}
export interface RemotePending {
  id: string;
  title: string;
  detail: string;
  expiresAt: number;
}
export interface RemoteSettings {
  profile: RemoteProfile;
  enabled: boolean;
  relayUrl: string;
  clientUrl: string;
  trustDays: TrustDays;
  keepAwake: boolean;
  workspace: string;
}
export interface RemoteState extends RemoteSettings {
  status: 'off' | 'connecting' | 'connected' | 'error';
  error?: string;
  devices: RemoteDevice[];
  /** Browsers approved for their current connection only, while they stay connected. */
  temporaryDevices: RemoteDevice[];
  pending: RemotePending[];
  pairingUrl?: string;
  /** The relay registered the username to this laptop's key. */
  usernameClaimed: boolean;
  authenticatorReady: boolean;
}
export interface RemoteInvite {
  url: string;
  expiresAt: number;
}
export interface RemoteSetup {
  secret: string;
  uri: string;
}

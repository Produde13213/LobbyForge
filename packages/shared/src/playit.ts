import type { Host, PlayitTunnel, Server } from './types.ts';

export interface PlayitBinaryPin {
  version: string;
  releaseBaseUrl: string;
  windowsX64: {
    daemonAsset: string;
    cliAsset: string;
    daemonSha256: string;
    cliSha256: string;
  };
}

/**
 * Pinned official Playit agent release used for the automatic download.
 * Hashes were computed from the signed Windows x64 binaries published on
 * https://github.com/playit-cloud/playit-agent/releases/tag/v2.1.1
 */
export const PLAYIT_PIN: PlayitBinaryPin = {
  version: '2.1.1',
  releaseBaseUrl: 'https://github.com/playit-cloud/playit-agent/releases/download/v2.1.1',
  windowsX64: {
    daemonAsset: 'playitd-windows-x86_64-signed.exe',
    cliAsset: 'playit-windows-x86_64-signed.exe',
    daemonSha256: '7b39d362b045b929e93c52a389172bfc0f323c4e0578255854391a9478d0b636',
    cliSha256: '73839708c9d901dadc34689926cdefb5a32b7d4520110d37b037680eee5c94fc',
  },
};

export function defaultPlayitState(now = new Date().toISOString()) {
  return {
    status: 'not_installed' as const,
    installed: false,
    version: null,
    binaryVersion: null,
    phase: null,
    message: null,
    claimUrl: null,
    claimStatus: 'idle' as const,
    claimError: null,
    claimExpiresAt: null,
    tunnels: [],
    pendingTunnels: [],
    notices: [],
    accountStatus: null,
    loginLink: null,
    agentId: null,
    bytesIn: 0,
    bytesOut: 0,
    activeTcp: 0,
    activeUdp: 0,
    updatedAt: now,
  };
}

export interface TunnelMatch {
  tunnel: PlayitTunnel | null;
  publicAddress: string | null;
  /** Short explanation of why no address is shown. */
  reason: string | null;
  /** True only when the host agent and Playit daemon are connected and a matching tunnel is enabled. */
  active: boolean;
}

export function destinationPort(destination: string): number | null {
  const trimmed = destination.trim();
  const match = trimmed.match(/:(\d{1,5})$/);
  if (!match) return null;
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return port;
}

/**
 * Derive a server's public address from real Playit agent state.
 * Never assumes reachability: an address is only "active" when the host is
 * online, the Playit daemon reports `running`, and an enabled tunnel targets
 * the exact local port of the server.
 */
export function matchPlayitTunnel(server: Pick<Server, 'port' | 'status'>, host: Host | undefined | null): TunnelMatch {
  if (!host) {
    return { tunnel: null, publicAddress: null, reason: 'No host is assigned to this server.', active: false };
  }
  if (host.status !== 'online') {
    return {
      tunnel: null,
      publicAddress: null,
      reason: 'Host agent is offline. The host PC and agent must stay running.',
      active: false,
    };
  }
  const playit = host.playit;
  if (!playit || playit.status === 'not_installed') {
    return { tunnel: null, publicAddress: null, reason: 'Playit.gg is not set up on this host yet.', active: false };
  }
  if (playit.status !== 'running') {
    return {
      tunnel: null,
      publicAddress: null,
      reason:
        playit.status === 'waiting_for_secret' || playit.status === 'claiming'
          ? 'Playit agent is not linked to an account yet.'
          : `Playit agent is ${playit.status.replaceAll('_', ' ')}.`,
      active: false,
    };
  }
  const matching = (playit.tunnels ?? []).filter((tunnel) => destinationPort(tunnel.destination) === server.port);
  if (matching.length === 0) {
    return {
      tunnel: null,
      publicAddress: null,
      reason: `No Playit tunnel targets 127.0.0.1:${server.port} yet. Create a Minecraft Java tunnel with that local port in your Playit dashboard.`,
      active: false,
    };
  }
  const enabled = matching.find((tunnel) => !tunnel.isDisabled);
  if (!enabled) {
    const disabled = matching[0]!;
    return {
      tunnel: disabled,
      publicAddress: null,
      reason: disabled.disabledReason
        ? `The matching tunnel is disabled: ${disabled.disabledReason}`
        : 'The matching tunnel is disabled in Playit.',
      active: false,
    };
  }
  return {
    tunnel: enabled,
    publicAddress: enabled.displayAddress,
    reason: null,
    active: true,
  };
}

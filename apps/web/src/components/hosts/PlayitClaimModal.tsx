import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Link2,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react';
import { MCTOOLS, type Host } from '@lobbyforge/shared';
import { api, errorMessage } from '../../api';
import { useLive } from '../../state/live';
import { useToast } from '../../state/toast';
import { formatCountdown, useNow } from '../../lib/format';
import { CopyButton, Modal, Notice, Spinner } from '../ui';

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="claim-step">
      <span className="claim-step-num" aria-hidden="true">
        {n}
      </span>
      <div>
        <strong>{title}</strong>
        <div className="claim-step-body">{children}</div>
      </div>
    </li>
  );
}

export function PlayitClaimModal({
  host,
  open,
  onClose,
}: {
  host: Host | null;
  open: boolean;
  onClose: () => void;
}) {
  const toast = useToast();
  const { refreshHosts } = useLive();
  const now = useNow(1000);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoStarted = useRef(false);

  const playit = host?.playit ?? null;
  const waiting = playit?.claimStatus === 'waiting' && Boolean(playit.claimUrl);
  const approved = playit?.claimStatus === 'approved';
  const linked = playit?.status === 'running';
  const expired = Boolean(playit?.claimExpiresAt && Date.parse(playit.claimExpiresAt) <= now);
  const remaining = formatCountdown(playit?.claimExpiresAt ?? null, now);

  const start = useCallback(
    async (hostId: string) => {
      setStarting(true);
      setError(null);
      try {
        await api.post(`/api/hosts/${hostId}/playit/setup`, {});
        void refreshHosts().catch(() => undefined);
      } catch (caught) {
        setError(errorMessage(caught));
      } finally {
        setStarting(false);
      }
    },
    [refreshHosts],
  );

  // Generate a claim link automatically when the dialog opens without a pending claim.
  useEffect(() => {
    if (!open) {
      autoStarted.current = false;
      setError(null);
      return;
    }
    if (!host || !host.playit.installed || host.status !== 'online') return;
    if (autoStarted.current) return;
    autoStarted.current = true;
    if (host.playit.claimStatus !== 'waiting' && host.playit.status !== 'running') {
      void start(host.id);
    }
  }, [open, host, start]);

  if (!host) return null;

  const restart = async () => {
    if (!host) return;
    if (waiting) {
      await api.post(`/api/hosts/${host.id}/playit/cancel`, {}).catch(() => undefined);
    }
    await start(host.id);
  };

  const cancelClaim = async () => {
    if (!host || cancelling) return;
    setCancelling(true);
    setError(null);
    try {
      await api.post(`/api/hosts/${host.id}/playit/cancel`, {});
      toast.info('Playit.gg linking cancelled. Nothing was connected to your account.');
      onClose();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setCancelling(false);
    }
  };

  const hostOffline = host.status !== 'online';
  let footer: React.ReactNode;
  if (linked || (approved && !waiting)) {
    footer = (
      <>
        <button type="button" className="btn btn-secondary" onClick={() => void refreshHosts().catch(() => undefined)}>
          <RefreshCw size={15} aria-hidden="true" /> Refresh
        </button>
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Done
        </button>
      </>
    );
  } else if (waiting && !expired) {
    footer = (
      <>
        <button type="button" className="btn btn-secondary" onClick={() => void cancelClaim()} disabled={cancelling || starting}>
          {cancelling && <Spinner size={15} />} Cancel linking
        </button>
        <button type="button" className="btn btn-primary" onClick={() => void restart()} disabled={starting}>
          {starting && <Spinner size={15} />} Generate a new link
        </button>
      </>
    );
  } else {
    footer = (
      <>
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={starting}>
          Close
        </button>
        <button type="button" className="btn btn-primary" onClick={() => void restart()} disabled={starting || hostOffline}>
          {starting && <Spinner size={15} />} {starting ? 'Working…' : waiting ? 'Generate a new link' : 'Generate claim link'}
        </button>
      </>
    );
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      dismissable={!starting && !cancelling}
      title={
        <span className="modal-title-row">
          <Link2 size={20} aria-hidden="true" /> {linked ? 'Playit.gg is linked' : 'Connect Playit.gg'}
        </span>
      }
      subtitle={`Link the agent on “${host.name}” to your own Playit.gg account to get a public address for your servers.`}
      footer={footer}
    >
      {hostOffline && (
        <Notice tone="warn" title="This host is offline">
          The host agent on “{host.name}” must be online before Playit can be linked.
        </Notice>
      )}

      {error && (
        <div className="form-error" role="alert">
          <AlertCircle size={17} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {starting && !waiting && (
        <div className="claim-starting">
          <Spinner size={22} />
          <div>
            <strong>Starting the Playit daemon and creating a claim link…</strong>
            <p>The first run on Windows downloads the official signed Playit binaries (about 15 MB). This can take a few seconds.</p>
          </div>
        </div>
      )}

      {linked || (approved && !waiting) ? (
        <div className="claim-success">
          <div className={`claim-success-icon${linked ? '' : ' pending'}`} aria-hidden="true">
            {linked ? <CheckCircle2 size={30} /> : <Spinner size={26} />}
          </div>
          <h3>{linked ? 'Your host is connected to Playit.gg' : 'Approved — waiting for the daemon to connect…'}</h3>
          <p>
            {linked
              ? `The Playit daemon on ${host.name} is running. Create a Minecraft Java tunnel in your Playit.gg dashboard that points at the local port of each server you want to share — LobbyForge detects it automatically.`
              : 'Playit accepted the link. The agent will update this dialog as soon as the daemon reports it is running.'}
          </p>
          {linked && playit && playit.tunnels.length > 0 && (
            <ul className="claim-tunnels">
              {playit.tunnels.map((tunnel) => (
                <li key={tunnel.id}>
                  <code>{tunnel.displayAddress || tunnel.id}</code>
                  <span>→ {tunnel.destination}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="claim-success-actions">
            <a href={MCTOOLS.playitTunnelsUrl} target="_blank" rel="noreferrer noopener" className="btn btn-primary btn-sm">
              Open Playit.gg tunnels <ExternalLink size={14} aria-hidden="true" />
            </a>
          </div>
        </div>
      ) : waiting && playit?.claimUrl ? (
        <>
          {expired ? (
            <Notice tone="warn" title="This claim link has expired">
              Links are valid for 10 minutes. Generate a new one to try again.
            </Notice>
          ) : (
            <div className="claim-status">
              <span className="claim-status-pulse" aria-hidden="true" />
              <div>
                <strong>Waiting for you to approve in Playit.gg…</strong>
                <span>
                  {remaining ? (
                    <>
                      <Clock size={13} aria-hidden="true" /> Link expires in {remaining}. This dialog updates by itself.
                    </>
                  ) : (
                    'This dialog updates by itself.'
                  )}
                </span>
              </div>
            </div>
          )}

          <div className="claim-link-box">
            <code>{playit.claimUrl}</code>
            <div className="claim-link-actions">
              <CopyButton value={playit.claimUrl} label="Copy link" />
              <a href={playit.claimUrl} target="_blank" rel="noreferrer noopener" className="btn btn-primary btn-sm">
                Open claim page <ExternalLink size={14} aria-hidden="true" />
              </a>
            </div>
          </div>

          <ol className="claim-steps">
            <Step n={1} title="Open the Playit.gg claim page">
              Sign in to your Playit.gg account, or create one — it’s free. The page opens in a new tab and is served by Playit.gg, not
              LobbyForge.
            </Step>
            <Step n={2} title="Approve the agent">
              Confirm the claim for the agent named <code>lobbyforge-…</code>. Playit links it to your account; no password ever touches
              LobbyForge.
            </Step>
            <Step n={3} title="Come back here">
              The host agent exchanges the one-time code in the background and this dialog switches to “linked” automatically.
            </Step>
          </ol>

          <p className="claim-fine">
            <ShieldCheck size={14} aria-hidden="true" /> The claim code is single-use and expires after 10 minutes. Playit sends the agent a
            secret that is written only to the host’s encrypted Playit configuration — LobbyForge’s API never receives or stores it.
          </p>
        </>
      ) : playit?.claimStatus === 'error' ? (
        <Notice tone="danger" title="Playit could not create a claim link">
          {playit.claimError ?? 'The host agent reported an error while talking to Playit.gg. Check the host’s internet connection and try again.'}
        </Notice>
      ) : (
        <div className="claim-idle">
          <TriangleAlert size={22} aria-hidden="true" />
          <div>
            <strong>No active claim link</strong>
            <p>
              {playit?.message ??
                'Generate a claim link, then approve the agent in your Playit.gg account. You can cancel at any point before approving.'}
            </p>
          </div>
        </div>
      )}
    </Modal>
  );
}

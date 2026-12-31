import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Clock, ExternalLink, KeyRound, RefreshCw, Terminal, UserPlus } from 'lucide-react';
import { useAuth } from '../../state/auth';
import { useLive } from '../../state/live';
import { useToast } from '../../state/toast';
import { api, errorMessage, type PairingCodeResponse } from '../../api';
import { formatCountdown, useNow } from '../../lib/format';
import { CopyButton, Modal, Notice, Spinner } from '../ui';

export function PairHostModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { me } = useAuth();
  const { hosts, refreshHosts } = useLive();
  const toast = useToast();
  const now = useNow(1000);
  const [pairing, setPairing] = useState<PairingCodeResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const knownHostIds = useRef<Set<string>>(new Set());
  const hostsRef = useRef(hosts);
  hostsRef.current = hosts;

  const create = useCallback(async () => {
    setBusy(true);
    setError(null);
    knownHostIds.current = new Set(hostsRef.current.map((host) => host.id));
    try {
      const response = await api.post<PairingCodeResponse>('/api/hosts/pairing', {});
      setPairing(response);
    } catch (caught) {
      setPairing(null);
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }, []);

  // Reset and request a fresh single-use code whenever the dialog opens.
  useEffect(() => {
    if (!open) {
      setPairing(null);
      setError(null);
      setBusy(false);
      return;
    }
    setPairing(null);
    void create();
  }, [open, create]);

  // As soon as a brand-new host connects, pairing worked — close the dialog.
  useEffect(() => {
    if (!open || !pairing) return;
    const joined = hosts.find((host) => !knownHostIds.current.has(host.id) && host.status === 'online');
    if (joined) {
      toast.success(`“${joined.name}” paired and connected. You can create servers on it now.`);
      onClose();
    }
  }, [hosts, open, pairing, onClose, toast]);

  const expired = Boolean(pairing && Date.parse(pairing.expiresAt) <= now);
  const countdown = formatCountdown(pairing?.expiresAt ?? null, now);
  const hostsUsed = me?.usage?.hosts ?? hosts.length;
  const hostLimit = me?.limits?.hosts;
  const atLimit = hostLimit !== undefined && hostsUsed >= hostLimit;

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      dismissable={!busy}
      title={
        <span className="modal-title-row">
          <UserPlus size={20} aria-hidden="true" /> Pair a host
        </span>
      }
      subtitle="Add another Windows, Linux or macOS machine to your account. Each host runs its own LobbyForge agent."
      footer={
        <>
          <span className="modal-foot-note">
            {hostLimit !== undefined ? `Hosts: ${hostsUsed} of ${hostLimit} used on your plan` : ''}
          </span>
          <div className="modal-foot-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
              Close
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void create()} disabled={busy || atLimit}>
              {busy ? <Spinner size={15} /> : <RefreshCw size={15} aria-hidden="true" />}
              {pairing ? 'New code' : 'Create pairing code'}
            </button>
          </div>
        </>
      }
    >
      <div className="pair-body">
        {atLimit && (
          <Notice tone="warn" title="Host limit reached">
            Your plan includes up to {hostLimit} host{hostLimit === 1 ? '' : 's'}. Remove a remote host first, or wait for paid plans to
            become available.
          </Notice>
        )}

        {error && (
          <div className="form-error" role="alert">
            <AlertCircle size={17} aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {busy && !pairing && !atLimit && (
          <div className="inline-loader">
            <Spinner size={20} /> Creating a single-use pairing code…
          </div>
        )}

        {pairing && (
          <>
            <div className={`pair-code-box${expired ? ' pair-code-expired' : ''}`}>
              <div className="pair-code-main">
                <span className="pair-code-label">
                  <KeyRound size={14} aria-hidden="true" /> One-time pairing code
                </span>
                <code className="pair-code">{pairing.code}</code>
              </div>
              <div className="pair-code-side">
                <CopyButton value={pairing.code} label="Copy code" />
                <span className="pair-expiry">
                  <Clock size={13} aria-hidden="true" />
                  {expired ? 'Expired — generate a new code' : `Expires in ${countdown}`}
                </span>
              </div>
            </div>

            {expired ? (
              <Notice tone="warn" title="This code has expired">
                Pairing codes are valid for 10 minutes. Generate a new code — the command below will update automatically.
              </Notice>
            ) : (
              <p className="waiting-line">
                <Spinner size={14} /> Waiting for the host to pair… this dialog closes by itself when it connects.
              </p>
            )}

            <ol className="pair-steps">
              <li className="pair-step">
                <span className="pair-step-num" aria-hidden="true">
                  1
                </span>
                <div>
                  <strong>Copy the host agent onto the other machine</strong>
                  <p>
                    The agent is a single self-contained file, <code>{pairing.agentScript}</code>, built into{' '}
                    <code>apps/agent/dist/</code> of your LobbyForge installation. It needs {pairing.nodeRequirement}. Java 21+ is required
                    for modern Minecraft servers, not for the agent itself.
                  </p>
                  <div className="pair-note">
                    No installer or desktop app yet — bundling the agent into a one-click Windows installer is the next roadmap milestone.
                    For now, copy the file and run it with Node.js.
                  </div>
                </div>
              </li>
              <li className="pair-step">
                <span className="pair-step-num" aria-hidden="true">
                  2
                </span>
                <div>
                  <strong>Run this command in a terminal on that machine</strong>
                  <div className="code-block">
                    <code>{pairing.command}</code>
                    <CopyButton compact value={pairing.command} label="Copy command" />
                  </div>
                  <p>
                    <Terminal size={13} aria-hidden="true" /> Run it from the folder that contains <code>{pairing.agentScript}</code>. The
                    host must be able to reach <code>{pairing.apiUrl}</code> — if that address is <code>127.0.0.1</code> or{' '}
                    <code>localhost</code>, it only works on this PC. For a remote machine, use the public HTTPS address of your LobbyForge
                    API (configured with <code>PUBLIC_URL</code> and <code>APP_ORIGIN</code>).
                  </p>
                </div>
              </li>
              <li className="pair-step">
                <span className="pair-step-num" aria-hidden="true">
                  3
                </span>
                <div>
                  <strong>Keep the agent running</strong>
                  <p>
                    The agent exchanges the code for its own host credential, stores it encrypted on that machine (Windows DPAPI, or an
                    owner-only file elsewhere), then connects and reconnects automatically. The code is single-use and expires in 10
                    minutes; after pairing, restart the agent without arguments to reconnect.
                  </p>
                </div>
              </li>
            </ol>

            <div className="pair-foot">
              <span>
                <CheckCircle2 size={14} aria-hidden="true" /> The new host appears in this list with a live badge when it connects.
              </span>
              <a href="https://nodejs.org/en/download" target="_blank" rel="noreferrer noopener">
                Get Node.js <ExternalLink size={12} aria-hidden="true" />
              </a>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

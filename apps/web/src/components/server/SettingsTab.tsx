import { useEffect, useState, type FormEvent } from 'react';
import { AlertCircle, Info, Lock, Save, Trash2 } from 'lucide-react';
import type { AccountLimits, Host, Server } from '@lobbyforge/shared';
import { CROSSPLAY, MCTOOLS, softwareLabel } from '@lobbyforge/shared';
import { api, errorMessage, type ServerResponse } from '../../api';
import { useLive } from '../../state/live';
import { useToast } from '../../state/toast';
import { formatDateTime } from '../../lib/format';
import { Badge, CopyButton, Field, Notice, Spinner } from '../ui';
import { useServerPower } from '../ServerCard';

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _.-]*$/;
const PRINTABLE_ASCII = /^[\x20-\x7E]+$/;

interface FormState {
  name: string;
  memoryMb: number;
  motd: string;
  maxPlayers: number;
  onlineMode: boolean;
}

function fromServer(server: Server): FormState {
  return {
    name: server.name,
    memoryMb: server.memoryMb,
    motd: server.motd,
    maxPlayers: server.maxPlayers,
    onlineMode: server.onlineMode,
  };
}

export function SettingsTab({
  server,
  host,
  limits,
  planName,
  onRequestDelete,
}: {
  server: Server;
  host: Host | null;
  limits: AccountLimits;
  planName: string;
  onRequestDelete: () => void;
}) {
  const { upsertServer } = useLive();
  const toast = useToast();
  const { busy: powerBusy, run: runPower } = useServerPower();
  const [form, setForm] = useState<FormState>(() => fromServer(server));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [crossplayPort, setCrossplayPort] = useState<number>(server.bedrockPort ?? CROSSPLAY.defaultBedrockPort);
  const [crossplayBusy, setCrossplayBusy] = useState(false);
  const [crossplayError, setCrossplayError] = useState<string | null>(null);

  useEffect(() => {
    setForm(fromServer(server));
    setError(null);
    setCrossplayPort(server.bedrockPort ?? CROSSPLAY.defaultBedrockPort);
    setCrossplayError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.id]);

  const lockedByState = server.status !== 'stopped' && server.status !== 'error';
  const locked = lockedByState || !server.hostOnline;
  const dirty =
    form.name.trim() !== server.name ||
    form.memoryMb !== server.memoryMb ||
    form.motd.trim() !== server.motd ||
    form.maxPlayers !== server.maxPlayers ||
    form.onlineMode !== server.onlineMode;

  const validate = (): string | null => {
    const name = form.name.trim();
    if (!name) return 'Server name is required.';
    if (name.length > 40 || !NAME_PATTERN.test(name)) {
      return 'Use 1–40 characters: letters, numbers, spaces, dots, dashes and underscores, starting with a letter or number.';
    }
    if (!Number.isInteger(form.memoryMb) || form.memoryMb < limits.minMemoryMb || form.memoryMb > limits.maxMemoryMb) {
      return `Memory must be between ${limits.minMemoryMb} and ${limits.maxMemoryMb} MB on the ${planName} plan.`;
    }
    const motd = form.motd.trim();
    if (!motd) return 'Message of the day is required.';
    if (motd.length > 60) return 'Message of the day can be at most 60 characters.';
    if (!PRINTABLE_ASCII.test(motd)) return 'Message of the day must use plain ASCII characters.';
    if (!Number.isInteger(form.maxPlayers) || form.maxPlayers < 1 || form.maxPlayers > 200) return 'Max players must be between 1 and 200.';
    return null;
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (locked) {
      setError('Stop the server before changing its settings.');
      return;
    }
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const data = await api.patch<ServerResponse>(`/api/servers/${server.id}`, {
        name: form.name.trim(),
        memoryMb: form.memoryMb,
        motd: form.motd.trim(),
        maxPlayers: form.maxPlayers,
        onlineMode: form.onlineMode,
      });
      upsertServer(data.server);
      setForm(fromServer(data.server));
      toast.success('Settings saved to LobbyForge and to server.properties on the host.');
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  const enableCrossplay = async () => {
    if (crossplayBusy) return;
    setCrossplayError(null);
    setCrossplayBusy(true);
    try {
      const data = await api.post<ServerResponse>(`/api/servers/${server.id}/crossplay`, {
        enabled: true,
        bedrockPort: crossplayPort,
      });
      upsertServer(data.server);
      toast.success('Bedrock cross-play enabled. Geyser and Floodgate are installed.');
    } catch (caught) {
      setCrossplayError(errorMessage(caught));
    } finally {
      setCrossplayBusy(false);
    }
  };

  const disableCrossplay = async () => {
    if (crossplayBusy) return;
    setCrossplayError(null);
    setCrossplayBusy(true);
    try {
      const data = await api.post<ServerResponse>(`/api/servers/${server.id}/crossplay`, { enabled: false });
      upsertServer(data.server);
      toast.success('Bedrock cross-play disabled.');
    } catch (caught) {
      setCrossplayError(errorMessage(caught));
    } finally {
      setCrossplayBusy(false);
    }
  };

  return (
    <div className="tab-stack">
      {error && (
        <div className="form-error" role="alert">
          <AlertCircle size={17} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {locked && (
        <Notice
          tone="warn"
          title={!server.hostOnline ? 'Host agent offline' : server.status === 'installing' ? 'Installation in progress' : 'Stop the server to edit settings'}
          action={
            !server.hostOnline ? undefined : server.status === 'running' || server.status === 'starting' ? (
              <button type="button" className="btn btn-secondary btn-sm" disabled={powerBusy !== null} onClick={() => void runPower(server, 'stop')}>
                {powerBusy === 'stop' && <Spinner size={14} />} Stop server
              </button>
            ) : undefined
          }
        >
          {!server.hostOnline
            ? 'Settings are written to server.properties by the host agent. Start the agent on this machine to edit them.'
            : server.status === 'installing'
              ? 'Wait for the installation to finish before changing settings.'
              : 'Minecraft only reads server.properties at startup, and LobbyForge will not rewrite it while the server is running. Stop the server first.'}
        </Notice>
      )}

      <form className="panel settings-form" onSubmit={onSubmit} noValidate>
        <div className="panel-head">
          <div>
            <h2>Server settings</h2>
            <p>
              {locked
                ? 'Editing is locked while the server is not stopped. The current values are shown below.'
                : 'Changes are written to server.properties on the host and take effect the next time the server starts.'}
            </p>
          </div>
          <button type="submit" className="btn btn-primary" disabled={saving || locked || !dirty}>
            {saving ? <Spinner size={15} /> : <Save size={15} aria-hidden="true" />}
            {saving ? 'Saving…' : dirty ? 'Save changes' : 'Saved'}
          </button>
        </div>

        <fieldset className="settings-fieldset" disabled={locked || saving}>
          <div className="form-grid-2">
            <Field label="Server name" htmlFor="set-name" hint="Shown across LobbyForge. 1–40 characters.">
              <input
                id="set-name"
                className="input"
                value={form.name}
                maxLength={40}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
              />
            </Field>
            <Field label="Message of the day" htmlFor="set-motd" hint="Shown in the Minecraft multiplayer list. Up to 60 ASCII characters.">
              <input
                id="set-motd"
                className="input"
                value={form.motd}
                maxLength={60}
                onChange={(event) => setForm({ ...form, motd: event.target.value })}
              />
            </Field>
          </div>

          <div className="form-grid-2">
            <Field
              label="Memory"
              htmlFor="set-memory"
              hint={`${limits.minMemoryMb}–${limits.maxMemoryMb} MB on your ${planName} plan. Applied as -Xms/-Xmx when the server starts.`}
            >
              <div className="memory-control">
                <input
                  className="range"
                  type="range"
                  min={limits.minMemoryMb}
                  max={limits.maxMemoryMb}
                  step={128}
                  value={Math.min(limits.maxMemoryMb, Math.max(limits.minMemoryMb, form.memoryMb))}
                  onChange={(event) => setForm({ ...form, memoryMb: Number(event.target.value) })}
                  aria-label="Server memory in megabytes"
                />
                <div className="input-suffix">
                  <input
                    id="set-memory"
                    className="input"
                    type="number"
                    min={limits.minMemoryMb}
                    max={limits.maxMemoryMb}
                    step={128}
                    value={form.memoryMb}
                    onChange={(event) => setForm({ ...form, memoryMb: Number(event.target.value) })}
                  />
                  <span>MB</span>
                </div>
              </div>
            </Field>
            <Field label="Max players" htmlFor="set-players" hint="1–200. Enforced by the Minecraft server.">
              <input
                id="set-players"
                className="input"
                type="number"
                min={1}
                max={200}
                value={form.maxPlayers}
                onChange={(event) => setForm({ ...form, maxPlayers: Number(event.target.value) })}
              />
            </Field>
          </div>

          <label className={`check-row${form.onlineMode ? ' checked' : ''}`}>
            <input type="checkbox" checked={form.onlineMode} onChange={(event) => setForm({ ...form, onlineMode: event.target.checked })} />
            <span>
              <strong>Online mode</strong>
              <small>Players must be authenticated by Mojang to join. Disable only if you know why you need offline mode.</small>
            </span>
          </label>
        </fieldset>

        <div className="settings-readonly">
          <div>
            <span className="ro-label">Software</span>
            <span className="ro-value">
              {softwareLabel(server.software)} · {server.versionLabel}
            </span>
          </div>
          <div>
            <span className="ro-label">Host</span>
            <span className="ro-value">{server.hostName}</span>
          </div>
          <div>
            <span className="ro-label">Created</span>
            <span className="ro-value">{formatDateTime(server.createdAt)}</span>
          </div>
          <div>
            <span className="ro-label">Server ID</span>
            <span className="ro-value ro-mono">
              {server.id} <CopyButton value={server.id} compact label="Copy server ID" />
            </span>
          </div>
        </div>
        <p className="panel-foot-note">
          <Info size={13} aria-hidden="true" /> The port ({server.port}) and server software are fixed when a server is created. To change them,
          create a new server. World files are kept on {host?.name ?? 'the host'} in the agent’s data folder — LobbyForge does not upload them.
        </p>
      </form>

      {server.software === 'paper' && (
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Bedrock cross-play (Geyser)</h2>
              <p>
                Let Minecraft: Bedrock Edition players join this Java server. Installs Geyser and Floodgate into the plugins
                folder. Requires the server to be stopped.
              </p>
            </div>
            <Badge tone={server.crossplayEnabled ? 'ok' : 'muted'}>
              {server.crossplayEnabled ? 'Enabled' : 'Disabled'}
            </Badge>
          </div>

          {crossplayError && (
            <div className="form-error" role="alert">
              <AlertCircle size={17} aria-hidden="true" />
              <span>{crossplayError}</span>
            </div>
          )}

          {server.crossplayEnabled ? (
            <>
              <p>
                Bedrock players connect on port <strong>{server.bedrockPort}</strong>. Java players keep using port {server.port}.
                Ask Bedrock friends to add a server with this host’s address and port {server.bedrockPort}.
              </p>
              <p className="panel-foot-note">
                <Info size={13} aria-hidden="true" /> Forward both <strong>UDP and TCP</strong> on port {server.bedrockPort} when playing
                over the internet: Geyser’s NetherNet transport uses UDP for gameplay and TCP for built-in signaling on the same port. A
                ViaVersion jar is added automatically when the server version is older than Geyser’s Java target.
              </p>
              <div className="danger-row">
                <div className="danger-text">
                  <div>
                    <strong>Disable cross-play</strong>
                    <p>Removes Geyser, Floodgate and the cross-play-managed ViaVersion jar from the plugins folder. Bedrock players will no longer be able to join.</p>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void disableCrossplay()}
                  disabled={crossplayBusy || locked}
                >
                  {crossplayBusy && <Spinner size={15} />} Disable
                </button>
              </div>
            </>
          ) : (
            <div className="form-grid-2">
              <Field
                label="Bedrock port"
                htmlFor="cp-bedrock-port"
                hint="Port Bedrock clients connect to (UDP and TCP). Must differ from every Java port on this host. Default 19142."
              >
                <input
                  id="cp-bedrock-port"
                  className="input"
                  type="number"
                  min={1024}
                  max={65535}
                  value={crossplayPort}
                  onChange={(event) => setCrossplayPort(Number(event.target.value))}
                  disabled={locked || crossplayBusy}
                />
              </Field>
              <div className="field" style={{ alignSelf: 'end' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void enableCrossplay()}
                  disabled={crossplayBusy || locked}
                >
                  {crossplayBusy && <Spinner size={15} />} Enable cross-play
                </button>
              </div>
            </div>
          )}
          <p className="panel-foot-note">
            <Info size={13} aria-hidden="true" /> Geyser and Floodgate are downloaded from GeyserMC and checksum-verified on the host.
            See the <a href={CROSSPLAY.docsUrl} target="_blank" rel="noreferrer noopener">Geyser setup guide</a> for Bedrock client
            connection tips.
          </p>
        </section>
      )}

      <section className="panel danger-zone">
        <div className="panel-head">
          <div>
            <h2>Danger zone</h2>
            <p>Deleting a server stops it and permanently removes its files from the host.</p>
          </div>
        </div>
        <div className="danger-row">
          <div className="danger-text">
            <Lock size={16} aria-hidden="true" />
            <div>
              <strong>Delete this server</strong>
              <p>
                Removes the world, server JAR, configuration it generated and <code>plugins/</code> folder clearly located in{' '}
                <code>servers/&lt;id&gt;/</code> on {server.hostName}. This cannot be undone. The host agent must be online.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-danger"
            onClick={onRequestDelete}
            disabled={!server.hostOnline || server.status === 'installing'}
            title={!server.hostOnline ? 'The host agent must be online to delete server files' : undefined}
          >
            <Trash2 size={15} aria-hidden="true" /> Delete server
          </button>
        </div>
        <p className="panel-foot-note">
          Read the <a href={MCTOOLS.eulaUrl} target="_blank" rel="noreferrer noopener">Minecraft EULA</a> for the terms that apply to the software
          your server runs.
        </p>
      </section>
    </div>
  );
}

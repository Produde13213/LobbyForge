import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ArrowDownToLine, Eraser, RefreshCw, Send, Terminal } from 'lucide-react';
import type { Server, ServerLogEntry } from '@lobbyforge/shared';
import { api, errorMessage } from '../../api';
import { useLive } from '../../state/live';
import { useToast } from '../../state/toast';
import { timeOfDay } from '../../lib/format';
import { Spinner, StatusBadge } from '../ui';

type LineTone = 'normal' | 'warn' | 'error' | 'system';

function lineTone(entry: ServerLogEntry): LineTone {
  if (entry.stream === 'system') return 'system';
  if (entry.stream === 'stderr' || /\b(ERROR|SEVERE|FATAL)\b/.test(entry.line)) return 'error';
  if (/\bWARN(ING)?\b/.test(entry.line)) return 'warn';
  return 'normal';
}

export function ConsoleTab({ server }: { server: Server }) {
  const { logs, loadLogs, clearLogs, ws } = useLive();
  const toast = useToast();
  const entries = logs[server.id] ?? [];
  const scroller = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [follow, setFollow] = useState(true);
  const [command, setCommand] = useState('');
  const [sending, setSending] = useState(false);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [history, setHistory] = useState<string[]>(() => {
    try {
      const raw = window.sessionStorage.getItem(`lf.cmd.${server.id}`);
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);

  const running = server.status === 'running';
  const canRefresh = server.hostOnline;

  const scrollToBottom = () => {
    const node = scroller.current;
    if (node) node.scrollTop = node.scrollHeight;
  };

  useEffect(() => {
    if (follow) scrollToBottom();
  }, [entries.length, follow]);

  useEffect(() => {
    if (server.hostOnline) {
      const node = scroller.current;
      if (node) node.scrollTop = node.scrollHeight;
    }
    // Only when switching servers or when the server comes online.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.id, server.hostOnline]);

  const onScroll = () => {
    const node = scroller.current;
    if (!node) return;
    const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 36;
    if (atBottom !== follow) setFollow(atBottom);
  };

  const refresh = async () => {
    if (loadingLogs) return;
    setLoadingLogs(true);
    await loadLogs(server.id);
    setLoadingLogs(false);
  };

  const send = async (event: FormEvent) => {
    event.preventDefault();
    const text = command.trim();
    if (!text || sending || !running) return;
    setSending(true);
    try {
      await api.post(`/api/servers/${server.id}/command`, { command: text });
      const next = [...history.filter((item) => item !== text), text].slice(-50);
      setHistory(next);
      try {
        window.sessionStorage.setItem(`lf.cmd.${server.id}`, JSON.stringify(next));
      } catch {
        /* session storage is optional */
      }
      setHistoryIndex(null);
      setCommand('');
      setFollow(true);
      inputRef.current?.focus();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowUp') {
      if (history.length === 0) return;
      event.preventDefault();
      const nextIndex = historyIndex === null ? history.length - 1 : Math.max(0, historyIndex - 1);
      setHistoryIndex(nextIndex);
      setCommand(history[nextIndex] ?? '');
    } else if (event.key === 'ArrowDown') {
      if (historyIndex === null) return;
      event.preventDefault();
      const nextIndex = historyIndex + 1;
      if (nextIndex >= history.length) {
        setHistoryIndex(null);
        setCommand('');
      } else {
        setHistoryIndex(nextIndex);
        setCommand(history[nextIndex] ?? '');
      }
    }
  };

  const rendered = useMemo(
    () =>
      entries.map((entry, index) => {
        const tone = lineTone(entry);
        return (
          <div key={`${entry.ts}-${index}`} className={`log-line log-${tone}`}>
            <span className="log-time">{timeOfDay(entry.ts)}</span>
            <span className="log-text">{entry.line}</span>
          </div>
        );
      }),
    [entries],
  );

  return (
    <div className="console-tab">
      <div className="console-shell">
        <div className="console-head">
          <div className="console-head-left">
            <span className="console-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <Terminal size={15} aria-hidden="true" />
            <strong>{server.name}</strong>
            <span className="console-meta">console · last {entries.length} lines</span>
          </div>
          <div className="console-head-right">
            <span className={`conn-chip conn-${ws}`}>{ws === 'live' ? 'Streaming live' : ws === 'connecting' ? 'Connecting…' : 'Reconnecting…'}</span>
            <StatusBadge status={server.status} />
            <button
              type="button"
              className={`btn btn-ghost btn-xs${follow ? ' toggle-on' : ''}`}
              onClick={() => {
                const next = !follow;
                setFollow(next);
                if (next) scrollToBottom();
              }}
              title="Automatically scroll to the newest line"
            >
              <ArrowDownToLine size={14} aria-hidden="true" /> Follow
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => void refresh()}
              disabled={!canRefresh || loadingLogs}
              title="Reload the recent console history from the host"
            >
              {loadingLogs ? <Spinner size={13} /> : <RefreshCw size={14} aria-hidden="true" />} Refresh
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => clearLogs(server.id)}
              disabled={entries.length === 0}
              title="Clear this view only — the server keeps its own log files"
            >
              <Eraser size={14} aria-hidden="true" /> Clear view
            </button>
          </div>
        </div>

        <div className="console-body" ref={scroller} onScroll={onScroll} tabIndex={0} aria-label={`${server.name} console output`}>
          {rendered.length === 0 ? (
            <div className="console-empty">
              {server.hostOnline ? (
                <>
                  <Terminal size={26} aria-hidden="true" />
                  <p>No console output yet.</p>
                  <span>
                    {running
                      ? 'The server is running, but it has not printed anything since the agent started. Output appears here the moment it does.'
                      : 'Start the server and its log will stream here in real time.'}
                  </span>
                </>
              ) : (
                <>
                  <Terminal size={26} aria-hidden="true" />
                  <p>The host agent is offline.</p>
                  <span>Console history and commands will return as soon as “{server.hostName}” reconnects.</span>
                </>
              )}
            </div>
          ) : (
            rendered
          )}
        </div>

        <form className="console-input" onSubmit={onSubmitSafe(send)}>
          <span className="console-prompt" aria-hidden="true">
            &gt;
          </span>
          <input
            ref={inputRef}
            type="text"
            value={command}
            onChange={(event) => setCommand(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={
              running
                ? 'Type a server command, e.g. say Hello! or list — press Enter to send'
                : server.status === 'starting'
                  ? 'The server is starting… commands unlock once it is running'
                  : 'Start the server to send commands'
            }
            disabled={!running || sending}
            maxLength={500}
            autoComplete="off"
            spellCheck={false}
            aria-label="Server command"
          />
          <button type="submit" className="btn btn-primary btn-sm" disabled={!running || sending || command.trim().length === 0}>
            {sending ? <Spinner size={14} /> : <Send size={14} aria-hidden="true" />}
            Send
          </button>
        </form>
      </div>

      <div className="console-help">
        <p>
          Commands are sent straight to the server’s standard input as if you were sitting at its terminal. Use the ↑ and ↓ arrow keys to
          recall commands from this session. Slash-commands like <code>/list</code> work with or without the leading slash.
        </p>
        <p>
          <strong>Keep the host running.</strong> Output is captured by the agent on {server.hostName}; if that machine or the agent
          stops, the server stops with it.
        </p>
      </div>
    </div>
  );
}

// Wraps the submit handler so the form keeps TypeScript happy about the event type.
function onSubmitSafe(send: (event: FormEvent) => Promise<void>) {
  return (event: FormEvent) => {
    void send(event);
  };
}

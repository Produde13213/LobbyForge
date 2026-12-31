import { Link } from 'react-router-dom';
import {
  ArrowRight,
  CheckCircle2,
  Cpu,
  Download,
  Globe,
  HardDrive,
  LayoutDashboard,
  Lock,
  Monitor,
  Package,
  Play,
  Radio,
  Rocket,
  ShieldCheck,
  Sparkles,
  Terminal,
  TriangleAlert,
  Users,
  Zap,
} from 'lucide-react';
import { PLAN_LIST } from '@lobbyforge/shared';
import { useAuth } from '../state/auth';
import { PlanCard } from '../components/PlanCard';

const FEATURES = [
  {
    icon: Download,
    title: 'One-click Minecraft Java',
    text: 'Pick Paper or Vanilla and a release. LobbyForge resolves the official artifact, verifies its checksum on your host and writes the EULA and server.properties for you.',
  },
  {
    icon: Package,
    title: 'Plugins from Modrinth',
    text: 'Search, install, update and remove Paper plugins straight from the official Modrinth API — filtered to your server’s Minecraft version and loaders.',
  },
  {
    icon: Globe,
    title: 'Public access with Playit.gg',
    text: 'Link the official Playit agent to your own account, then see the tunnel that targets your server port. Tunnel state and server state are always shown separately.',
  },
  {
    icon: Terminal,
    title: 'Live console & logs',
    text: 'Watch stdout stream in real time, send commands like you’re at the keyboard, and keep the last 1,500 lines per server for when you need to look back.',
  },
  {
    icon: Cpu,
    title: 'Real telemetry',
    text: 'CPU, memory, uptime and player counts come straight from the server process on your host. If a number isn’t measured, LobbyForge shows a dash instead of a guess.',
  },
  {
    icon: HardDrive,
    title: 'Hosts you own',
    text: 'The bundled host agent runs on your gaming PC. Pair more Windows, Linux or macOS machines with one-time codes and manage them from one dashboard.',
  },
];

const STEPS = [
  {
    n: '01',
    icon: LayoutDashboard,
    title: 'Create your free account',
    text: 'The first account on a local installation automatically claims the built-in host. Everything on the Free plan is usable right away — no card, because billing isn’t enabled yet.',
  },
  {
    n: '02',
    icon: Sparkles,
    title: 'Forge a server',
    text: 'Choose Paper or Vanilla, a version and build, RAM and a port. Your host downloads the server JAR from the official source, verifies it and configures it while you watch.',
  },
  {
    n: '03',
    icon: Play,
    title: 'Start it and share it',
    text: 'Hit Start, follow the console, add plugins, then link Playit.gg for a public address. Keep the host PC, the server and the agent running while friends connect.',
  },
];

const ROADMAP = [
  {
    phase: 'Phase 1 · Now',
    title: 'Web dashboard + host agent',
    text: 'Minecraft Java on this PC: install, start, stop, restart, console, metrics, Modrinth plugins, Playit.gg linking, remote host pairing, accounts and plans.',
    state: 'Available',
    active: true,
  },
  {
    phase: 'Phase 2 · Next',
    title: 'Windows desktop app',
    text: 'A proper installer and tray app that bundles the agent, starts on login and keeps the local host running without a terminal.',
    state: 'Planned',
    active: false,
  },
  {
    phase: 'Phase 3 · After',
    title: 'Linux & macOS hosts',
    text: 'First-class agent packages for Linux and macOS hosts, with the desktop app following on each platform.',
    state: 'Planned',
    active: false,
  },
  {
    phase: 'Phase 4 · Later',
    title: 'More games & companion',
    text: 'Additional dedicated-server games from the compatibility matrix, scheduled backups and monitoring, billing, and a mobile companion.',
    state: 'Planned',
    active: false,
  },
];

function HeroPreview() {
  return (
    <div className="preview-wrap" aria-label="Illustrative product preview">
      <div className="preview-glow" aria-hidden="true" />
      <div className="preview-window">
        <div className="preview-bar">
          <span className="preview-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className="preview-url">app.lobbyforge.local/servers/survival-smp</span>
          <span className="preview-live">
            <Radio size={12} aria-hidden="true" /> Live
          </span>
        </div>
        <div className="preview-body">
          <div className="preview-card">
            <div className="preview-card-head">
              <div>
                <div className="preview-kicker">SURVIVAL SMP</div>
                <div className="preview-title">Paper 26.3 · build 278</div>
              </div>
              <span className="badge badge-ok badge-pulse">
                <i className="badge-dot" /> Running
              </span>
            </div>
            <div className="preview-metrics">
              <div className="preview-metric">
                <span className="preview-metric-label">CPU</span>
                <div className="preview-meter">
                  <span style={{ width: '34%' }} />
                </div>
                <span className="preview-metric-value">34%</span>
              </div>
              <div className="preview-metric">
                <span className="preview-metric-label">Memory</span>
                <div className="preview-meter preview-meter-ok">
                  <span style={{ width: '58%' }} />
                </div>
                <span className="preview-metric-value">1.2 GB</span>
              </div>
              <div className="preview-metric preview-metric-players">
                <Users size={15} aria-hidden="true" />
                <span className="preview-metric-value">3 / 20 players</span>
              </div>
            </div>
            <div className="preview-address">
              <Globe size={15} aria-hidden="true" />
              <span>play.example-tunnel.net:25565</span>
              <span className="badge badge-ok">
                <i className="badge-dot" /> Tunnel active
              </span>
            </div>
          </div>
          <div className="preview-console" aria-hidden="true">
            <div className="preview-console-bar">
              <span>
                <Terminal size={13} /> console
              </span>
              <span>survival-smp</span>
            </div>
            <pre>
              <span className="c-dim">[12:04:01 INFO]:</span> Starting minecraft server version 26.3{'\n'}
              <span className="c-dim">[12:04:06 INFO]:</span> Preparing level "world"{'\n'}
              <span className="c-dim">[12:04:11 INFO]:</span> Done (10.842s)! For help, type "help"{'\n'}
              <span className="c-ok">[12:04:19 INFO]:</span> Alex joined the game{'\n'}
              <span className="c-ok">[12:04:26 INFO]:</span> Sam joined the game{'\n'}
              <span className="c-prompt">&gt;</span> say Welcome to the lobby!<span className="c-caret" />
            </pre>
          </div>
        </div>
      </div>
      <p className="preview-caption">Illustrative preview. Your dashboard shows real data reported by your own hosts.</p>
    </div>
  );
}

export function LandingPage() {
  const { user } = useAuth();
  const primaryTo = user ? '/app' : '/register';
  const primaryLabel = user ? 'Open your dashboard' : 'Start forging — it’s free';

  return (
    <div className="landing">
      <section className="hero">
        <div className="hero-bg" aria-hidden="true" />
        <div className="container hero-grid">
          <div className="hero-copy">
            <span className="pill">
              <span className="pill-dot" /> Phase 1 · Minecraft Java on your own hardware
            </span>
            <h1>
              Your servers.
              <br />
              Your hardware.
              <br />
              <span className="text-gradient">Your lobby.</span>
            </h1>
            <p className="hero-lead">
              LobbyForge is the control room for game servers you run yourself. Spin up Minecraft Java with one click, manage plugins
              from Modrinth, open a Playit.gg tunnel, and keep an eye on everything from a dashboard that only ever shows you the
              truth.
            </p>
            <div className="hero-cta">
              <Link to={primaryTo} className="btn btn-primary btn-lg">
                {primaryLabel}
                <ArrowRight size={18} aria-hidden="true" />
              </Link>
              <a href="#how" className="btn btn-secondary btn-lg">
                See how it works
              </a>
            </div>
            <ul className="hero-trust">
              <li>
                <CheckCircle2 size={16} aria-hidden="true" /> Free plan with 2 hosts &amp; 3 servers
              </li>
              <li>
                <CheckCircle2 size={16} aria-hidden="true" /> No card required — billing isn’t enabled yet
              </li>
              <li>
                <CheckCircle2 size={16} aria-hidden="true" /> No fake data, no placeholder buttons
              </li>
            </ul>
          </div>
          <HeroPreview />
        </div>
        <div className="container">
          <div className="fact-strip">
            <div className="fact">
              <span className="fact-value">Paper + Vanilla</span>
              <span className="fact-label">Official server JARs, checksum-verified on your host</span>
            </div>
            <div className="fact">
              <span className="fact-value">Modrinth API</span>
              <span className="fact-label">Plugins browsed, installed and updated from the official source</span>
            </div>
            <div className="fact">
              <span className="fact-value">Playit.gg agent</span>
              <span className="fact-label">Official signed binaries, linked to your own Playit account</span>
            </div>
            <div className="fact">
              <span className="fact-value">Windows first</span>
              <span className="fact-label">Bundled host agent for Windows today — Linux &amp; macOS hosts next</span>
            </div>
          </div>
        </div>
      </section>

      <section className="section" id="features">
        <div className="container">
          <div className="section-head">
            <span className="eyebrow">Everything in one place</span>
            <h2>Built for people who actually run the server</h2>
            <p>
              LobbyForge doesn’t rent you a computer. It orchestrates the machine you already have, using the official sources and
              tools for every piece of the puzzle.
            </p>
          </div>
          <div className="feature-grid">
            {FEATURES.map((feature) => (
              <article key={feature.title} className="feature-card">
                <div className="feature-icon" aria-hidden="true">
                  <feature.icon size={21} />
                </div>
                <h3>{feature.title}</h3>
                <p>{feature.text}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="section section-alt" id="how">
        <div className="container">
          <div className="section-head">
            <span className="eyebrow">How it works</span>
            <h2>From blank PC to playable lobby in three steps</h2>
          </div>
          <div className="steps-grid">
            {STEPS.map((step) => (
              <article key={step.n} className="step-card">
                <div className="step-top">
                  <span className="step-num">{step.n}</span>
                  <step.icon size={22} aria-hidden="true" />
                </div>
                <h3>{step.title}</h3>
                <p>{step.text}</p>
              </article>
            ))}
          </div>

          <div className="arch-panel">
            <div className="arch-copy">
              <span className="eyebrow">Under the hood</span>
              <h3>The website never pretends to be a game server</h3>
              <p>
                LobbyForge is split into four pieces on purpose: a public website, a small cloud API that stores accounts and
                desired state, a SQLite database, and a host agent that owns every server file and process on your machine.
              </p>
              <ul className="check-list">
                <li>
                  <ShieldCheck size={17} aria-hidden="true" />
                  <span>Static hosting alone can’t run game servers. Every server needs a running host agent.</span>
                </li>
                <li>
                  <Lock size={17} aria-hidden="true" />
                  <span>Host credentials are stored encrypted with Windows DPAPI on the PC that owns them.</span>
                </li>
                <li>
                  <TriangleAlert size={17} aria-hidden="true" />
                  <span>If your PC sleeps or the agent stops, servers and tunnels go offline — and the dashboard says so.</span>
                </li>
                <li>
                  <Zap size={17} aria-hidden="true" />
                  <span>No remote shell. The agent only executes a fixed list of typed operations such as start, stop and configure.</span>
                </li>
              </ul>
            </div>
            <div className="arch-diagram" aria-label="LobbyForge architecture">
              <div className="arch-node">
                <Monitor size={18} aria-hidden="true" />
                <div>
                  <strong>Browser</strong>
                  <span>Public site + dashboard</span>
                </div>
              </div>
              <div className="arch-link" aria-hidden="true">
                HTTPS · session cookie · WebSocket
              </div>
              <div className="arch-node arch-node-cloud">
                <Rocket size={18} aria-hidden="true" />
                <div>
                  <strong>LobbyForge API + database</strong>
                  <span>Accounts, plans, hosts, desired state</span>
                </div>
              </div>
              <div className="arch-link" aria-hidden="true">
                Authenticated agent link · typed operations only
              </div>
              <div className="arch-node arch-node-host">
                <HardDrive size={18} aria-hidden="true" />
                <div>
                  <strong>Host agent — your machine</strong>
                  <span>Server files, Java processes, Playit daemon</span>
                </div>
              </div>
              <div className="arch-split">
                <div className="arch-leaf">
                  <Play size={16} aria-hidden="true" /> Minecraft Java
                </div>
                <div className="arch-leaf">
                  <Globe size={16} aria-hidden="true" /> Playit.gg tunnel
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="section" id="plans">
        <div className="container">
          <div className="section-head">
            <span className="eyebrow">Plans</span>
            <h2>Start free. Upgrade when billing is ready.</h2>
            <p>
              Every account starts on the Free plan and its limits are enforced by the API today. Paid tiers are shown for
              transparency but are not on sale yet — there is no checkout to accidentally click.
            </p>
          </div>
          <div className="plans-grid">
            {PLAN_LIST.map((plan) => (
              <PlanCard
                key={plan.id}
                plan={plan}
                action={
                  plan.availableForPurchase ? (
                    <Link to={user ? '/app/plans' : '/register'} className="btn btn-primary btn-block">
                      {user ? 'View your plan' : 'Create a free account'}
                    </Link>
                  ) : (
                    <button type="button" className="btn btn-secondary btn-block" disabled>
                      Not on sale yet
                    </button>
                  )
                }
              />
            ))}
          </div>
        </div>
      </section>

      <section className="section section-alt" id="roadmap">
        <div className="container">
          <div className="section-head">
            <span className="eyebrow">Roadmap</span>
            <h2>Honest about what exists today</h2>
            <p>Web dashboard and host agent come first. Desktop apps, more operating systems and more games follow in order.</p>
          </div>
          <div className="roadmap">
            {ROADMAP.map((item) => (
              <article key={item.phase} className={`roadmap-item${item.active ? ' roadmap-active' : ''}`}>
                <div className="roadmap-marker" aria-hidden="true">
                  <span />
                </div>
                <div className="roadmap-body">
                  <div className="roadmap-meta">
                    <span className="roadmap-phase">{item.phase}</span>
                    <span className={`badge ${item.active ? 'badge-accent' : 'badge-muted'}`}>
                      <i className="badge-dot" />
                      {item.state}
                    </span>
                  </div>
                  <h3>{item.title}</h3>
                  <p>{item.text}</p>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="section">
        <div className="container">
          <div className="cta-band">
            <div>
              <h2>Ready to light the forge?</h2>
              <p>Create a free account and start your first Minecraft Java server on this PC in a few minutes.</p>
            </div>
            <div className="cta-actions">
              <Link to={user ? '/app/servers' : '/register'} className="btn btn-primary btn-lg">
                {user ? 'Go to your servers' : 'Create free account'}
                <ArrowRight size={18} aria-hidden="true" />
              </Link>
              {!user && (
                <Link to="/login" className="btn btn-secondary btn-lg">
                  I already have an account
                </Link>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

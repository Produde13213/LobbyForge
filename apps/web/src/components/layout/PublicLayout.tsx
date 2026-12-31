import { Link, Outlet } from 'react-router-dom';
import { Logo } from '../Logo';
import { useAuth } from '../../state/auth';

export function PublicLayout() {
  const { user } = useAuth();
  return (
    <div className="public-shell">
      <header className="public-nav">
        <div className="container public-nav-inner">
          <Link to="/" className="public-brand" aria-label="LobbyForge home">
            <Logo />
          </Link>
          <nav className="public-links" aria-label="Main navigation">
            <a href="/#features">Features</a>
            <a href="/#how">How it works</a>
            <a href="/#plans">Plans</a>
            <a href="/#roadmap">Roadmap</a>
          </nav>
          <div className="public-actions">
            {user ? (
              <Link to="/app" className="btn btn-primary btn-sm">
                Open dashboard
              </Link>
            ) : (
              <>
                <Link to="/login" className="btn btn-ghost btn-sm">
                  Sign in
                </Link>
                <Link to="/register" className="btn btn-primary btn-sm">
                  Get started
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <Outlet />

      <footer className="public-footer">
        <div className="container footer-grid">
          <div className="footer-brand">
            <Logo size="sm" />
            <p>
              Forge, run and share game servers on your own hardware. LobbyForge is a dashboard, a cloud API and a host agent — the
              game servers always run on machines you control.
            </p>
            <p className="footer-fine">
              Not affiliated with Mojang, Microsoft, PaperMC, Modrinth or Playit.gg. Minecraft is a trademark of Mojang Synergies AB.
            </p>
          </div>
          <div className="footer-col">
            <h4>Product</h4>
            <a href="/#features">Features</a>
            <a href="/#how">How it works</a>
            <a href="/#plans">Plans</a>
            <a href="/#roadmap">Roadmap</a>
          </div>
          <div className="footer-col">
            <h4>Account</h4>
            {user ? (
              <Link to="/app">Dashboard</Link>
            ) : (
              <>
                <Link to="/login">Sign in</Link>
                <Link to="/register">Create account</Link>
              </>
            )}
            <Link to="/app/hosts">Connect a host</Link>
            <Link to="/app/plans">Plans &amp; limits</Link>
          </div>
          <div className="footer-col">
            <h4>Legal</h4>
            <Link to="/privacy">Privacy policy</Link>
            <Link to="/terms">Terms of service</Link>
            <a href="https://aka.ms/MinecraftEULA" target="_blank" rel="noreferrer noopener">
              Minecraft EULA
            </a>
          </div>
        </div>
        <div className="container footer-bottom">
          <span>© {new Date().getFullYear()} LobbyForge. Phase 1 preview.</span>
          <span>Billing is intentionally not enabled yet — every account starts on the Free plan.</span>
        </div>
      </footer>
    </div>
  );
}

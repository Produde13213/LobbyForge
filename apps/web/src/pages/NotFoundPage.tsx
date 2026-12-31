import { Link } from 'react-router-dom';
import { LogoMark } from '../components/Logo';

export function NotFoundPage() {
  return (
    <div className="notfound">
      <LogoMark size={54} />
      <div className="notfound-code">404</div>
      <h1>This route never generated a lobby.</h1>
      <p>The page you were looking for doesn’t exist, or it moved while the forge was still hot.</p>
      <div className="notfound-actions">
        <Link to="/" className="btn btn-primary">
          Back to home
        </Link>
        <Link to="/app" className="btn btn-secondary">
          Open dashboard
        </Link>
      </div>
    </div>
  );
}

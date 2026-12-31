import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

const UPDATED = '27 December 2026';

function LegalShell({ title, intro, children }: { title: string; intro: string; children: React.ReactNode }) {
  return (
    <div className="legal-page">
      <div className="container legal-container">
        <Link to="/" className="legal-back">
          <ArrowLeft size={16} aria-hidden="true" /> Back to LobbyForge
        </Link>
        <span className="eyebrow">Legal</span>
        <h1>{title}</h1>
        <p className="legal-intro">{intro}</p>
        <p className="legal-updated">Last updated: {UPDATED}</p>
        <div className="legal-body">{children}</div>
      </div>
    </div>
  );
}

export function PrivacyPage() {
  return (
    <LegalShell
      title="Privacy Policy"
      intro="LobbyForge is designed to know as little about you as it needs to run your servers. This policy explains what the software stores, where it goes and what it never does."
    >
      <section>
        <h2>1. Who is responsible</h2>
        <p>
          LobbyForge is software you or your provider run. The operator of the LobbyForge installation you are using (the “operator”)
          is responsible for the account data described below. When you run LobbyForge on your own PC, you are that operator. This
          page describes the data the software handles by default; an operator may add their own policies on top.
        </p>
      </section>
      <section>
        <h2>2. What the API stores</h2>
        <ul>
          <li>
            <strong>Account data:</strong> your display name, email address, hashed password, role, plan and the time the account was
            created. Passwords are hashed with scrypt and a unique random salt; the plain password is never stored or logged.
          </li>
          <li>
            <strong>Sessions:</strong> a random session token lives only in your browser’s HttpOnly cookie. The database stores its
            SHA-256 hash, creation and expiry times, last-seen time, user agent and IP address so you can review and revoke active
            sessions.
          </li>
          <li>
            <strong>Hosts and servers:</strong> host names, platform/architecture, agent version, reported hardware information (Java
            version, CPU count, total memory, hostname), host credentials stored as hashes, server configuration (name, software,
            Minecraft version, port, memory, MOTD, player limit, online-mode), installed plugin metadata and saved status values.
            Credentials that the host agent needs for Playit.gg are encrypted on the host itself and are not sent to the API.
          </li>
          <li>
            <strong>Activity log:</strong> security-relevant actions such as sign-ins, password changes, server creation, plugin
            changes, host pairing and Playit requests, with timestamps and the acting account.
          </li>
          <li>
            <strong>Server console logs:</strong> recent console output (up to 1,500 lines per server) is kept by the host agent and
            relayed to your dashboard while it is open.
          </li>
        </ul>
      </section>
      <section>
        <h2>3. Cookies</h2>
        <p>
          LobbyForge uses a single strictly necessary cookie to keep you signed in. It is HttpOnly, SameSite=Lax and marked Secure when
          the site is served over HTTPS. There are no advertising or analytics cookies and no third-party trackers in the dashboard.
        </p>
      </section>
      <section>
        <h2>4. Data sent to third parties</h2>
        <p>
          LobbyForge calls these services to do its job. Only what is needed for each request is sent:
        </p>
        <ul>
          <li>
            <strong>Mojang / PaperMC:</strong> requests for the Minecraft version manifest and Paper builds. No account data is sent.
          </li>
          <li>
            <strong>Modrinth:</strong> plugin searches and version lookups for the Minecraft version of the server you are managing. No
            account data is sent.
          </li>
          <li>
            <strong>Playit.gg and GitHub:</strong> the host agent downloads signed Playit binaries from GitHub releases on Windows, and
            you link the agent to your own Playit.gg account through Playit’s claim flow. Playit’s own privacy policy governs your
            Playit account and tunnel traffic.
          </li>
          <li>
            <strong>Your Minecraft server:</strong> if you enable online-mode, Minecraft authentication happens between players, the game
            server and Mojang as usual.
          </li>
        </ul>
        <p>LobbyForge does not sell personal data and does not include crash-reporting or marketing SDKs.</p>
      </section>
      <section>
        <h2>5. Where data lives and how long</h2>
        <p>
          The API database is a SQLite file in the API’s data directory. Host credentials and server files live on each host machine. Data
          stays until you delete it: you can revoke sessions, delete servers (which removes their files from the host), unpair remote hosts
          and ask the operator to delete your account. Expired sessions and pairing codes are removed by the software.
        </p>
      </section>
      <section>
        <h2>6. Security</h2>
        <p>
          Passwords are hashed with scrypt, session tokens are random and stored hashed, state-changing API calls check their origin,
          responses carry strict security headers, and host credentials are encrypted at rest where the operating system supports it
          (Windows DPAPI via the logged-in user). No system can promise perfect security; if you believe you found a vulnerability,
          contact the operator of this installation.
        </p>
      </section>
      <section>
        <h2>7. Your choices</h2>
        <p>
          You can access and correct your profile details in the dashboard, review your activity and sessions, and disconnect hosts and
          Playit at any time. Depending on where you live you may have additional rights (access, correction, deletion, portability,
          objection) under laws such as the GDPR. Direct those requests to the operator of this installation.
        </p>
      </section>
      <section>
        <h2>8. Changes</h2>
        <p>
          This policy is updated when the software changes how it handles data. The date at the top shows the latest revision; material
          changes will be highlighted in the dashboard before they take effect.
        </p>
      </section>
    </LegalShell>
  );
}

export function TermsPage() {
  return (
    <LegalShell
      title="Terms of Service"
      intro="These terms cover your use of LobbyForge. The short version: it is a tool that helps you run game servers on hardware you control, and you stay responsible for those servers."
    >
      <section>
        <h2>1. The service</h2>
        <p>
          LobbyForge is server-management software made of a public website, an API, a database and a host agent. The API stores account
          and configuration data and relays typed operations; the host agent runs on machines you provide and is the only part that
          installs, starts or stops game servers. The software is in an early Phase 1 stage.
        </p>
      </section>
      <section>
        <h2>2. Accounts</h2>
        <p>
          You must provide accurate information, keep your password confidential and keep your email address up to date. You are
          responsible for activity under your account and for who you share servers or host access with. Tell the operator immediately if
          you believe your account has been compromised, and change your password to revoke other sessions.
        </p>
      </section>
      <section>
        <h2>3. Your hardware, your responsibility</h2>
        <p>
          Game servers run on machines you control and are not hosted by LobbyForge. That means uptime, internet connectivity, power,
          security of the host machine, backups and data on the host are your responsibility. A server is only reachable while the host PC,
          the server process and the host agent are all running. LobbyForge never claims a server or tunnel is online when it is not.
        </p>
      </section>
      <section>
        <h2>4. Third-party software and services</h2>
        <ul>
          <li>
            Minecraft server software and the game are provided by Mojang/Microsoft under their own terms, including the Minecraft EULA.
            LobbyForge downloads server JARs from Mojang’s and PaperMC’s official servers. Starting a server requires you to accept the
            Minecraft EULA, and you are responsible for complying with it.
          </li>
          <li>
            Plugins are downloaded from Modrinth’s CDN through its official API and are the work of their respective authors. Review and
            use plugins at your own risk.
          </li>
          <li>
            Playit.gg is an independent service. Linking it requires your own Playit.gg account and is subject to Playit’s terms. LobbyForge
            never asks for your Playit password and never controls your Playit account.
          </li>
          <li>
            LobbyForge is not affiliated with Mojang, Microsoft, PaperMC, Modrinth or Playit.gg. Product names are used only to describe
            compatibility.
          </li>
        </ul>
      </section>
      <section>
        <h2>5. Acceptable use</h2>
        <p>
          Do not use LobbyForge to break the law, infringe others’ rights, distribute malware, attack other systems, or run content that
          violates the Minecraft EULA or the rules of the services you connect. Do not attempt to bypass plan limits, probe other users’
          hosts or interfere with the API. The operator may remove content or suspend accounts that put the service or others at risk.
        </p>
      </section>
      <section>
        <h2>6. Plans and billing</h2>
        <p>
          Every account starts on the Free plan and its limits are enforced. Forge Pro and Forge Team are displayed for transparency but
          are not available for purchase and no payment is collected. If paid plans become available, pricing and renewal terms will be
          shown before any charge and these terms will be updated first.
        </p>
      </section>
      <section>
        <h2>7. Availability and changes</h2>
        <p>
          The software is provided as-is during its preview phase, without any service-level agreement or guarantee of availability, data
          retention or fitness for a particular purpose. Features may change, break or be removed as the project develops.
        </p>
      </section>
      <section>
        <h2>8. Limitation of liability</h2>
        <p>
          To the fullest extent permitted by law, LobbyForge and its contributors are not liable for indirect or consequential damages,
          lost worlds, lost data, player losses or lost profits arising from your use of the software. Nothing in these terms limits
          liability that cannot be limited by law.
        </p>
      </section>
      <section>
        <h2>9. Termination and changes to these terms</h2>
        <p>
          You can stop using LobbyForge at any time and ask the operator to delete your account. The software is licensed under the terms
          included with its source distribution; these terms cover the hosted dashboard and API experience. We will update this page when
          the terms change and surface significant changes in the dashboard.
        </p>
      </section>
      <section>
        <h2>10. Contact</h2>
        <p>Questions about these terms should go to the operator of the LobbyForge installation you are using.</p>
      </section>
    </LegalShell>
  );
}

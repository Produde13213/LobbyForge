import { Check, CreditCard, HardDrive, Info, LockKeyhole, MemoryStick, Package, Server as ServerIcon, ShieldCheck, X } from 'lucide-react';
import { PLAN_LIST, PLANS, getPlan, type PlanId } from '@lobbyforge/shared';
import { useAuth } from '../state/auth';
import { useLive } from '../state/live';
import { PlanCard } from '../components/PlanCard';
import { Badge, Notice, ProgressBar } from '../components/ui';

const COMPARE_ROWS: Array<{
  label: string;
  icon: React.ReactNode;
  value: (planId: PlanId) => string;
}> = [
  { label: 'Hosts', icon: <HardDrive size={15} aria-hidden="true" />, value: (id) => `${PLANS[id].limits.hosts}` },
  { label: 'Servers', icon: <ServerIcon size={15} aria-hidden="true" />, value: (id) => `${PLANS[id].limits.servers}` },
  {
    label: 'Memory per server',
    icon: <MemoryStick size={15} aria-hidden="true" />,
    value: (id) => `Up to ${PLANS[id].limits.maxMemoryMb >= 1024 ? `${Math.round(PLANS[id].limits.maxMemoryMb / 1024)} GB` : `${PLANS[id].limits.maxMemoryMb} MB`}`,
  },
  { label: 'Plugins per server', icon: <Package size={15} aria-hidden="true" />, value: (id) => `${PLANS[id].limits.pluginsPerServer}` },
];

const ENFORCED_TODAY = [
  'Creating servers stops at your plan’s server limit, checked by the API on every request.',
  'Pairing a new host stops at your plan’s host limit; the local built-in host counts as one host.',
  'Server memory is validated against your plan’s range when you create or edit a server.',
  'Installing plugins from Modrinth stops at your plan’s per-server plugin limit.',
];

const NOT_BUILT_YET = [
  'Billing, checkout, invoices and plan upgrades — every account stays on Free for now.',
  'Scheduled backups, restore and extended telemetry history (listed on paid tiers as planned features).',
  'Team roles, shared workspaces and audit log export.',
  'More games and desktop/mobile apps from the roadmap.',
];

export function PlansPage() {
  const { user, me } = useAuth();
  const { hosts, servers } = useLive();
  if (!user) return null;
  const currentPlan = getPlan(user.plan);
  const limits = me?.limits ?? currentPlan.limits;
  const hostsUsed = hosts.length || me?.usage?.hosts || 0;
  const serversUsed = servers.length || me?.usage?.servers || 0;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="page-eyebrow">Plans &amp; limits</p>
          <h1>Start free. Know exactly what’s included.</h1>
          <p className="page-sub">
            Every account starts on the Free plan. Its limits are enforced by the API today — no card, no trial timer and no hidden
            paywall.
          </p>
        </div>
        <div className="page-actions">
          <Badge tone="accent">
            <CreditCard size={13} aria-hidden="true" /> Billing disabled
          </Badge>
        </div>
      </header>

      <Notice
        tone="info"
        title="Paid plans are shown for transparency, not on sale"
        action={
          <span className="notice-chip">
            <LockKeyhole size={14} aria-hidden="true" /> Checkout not wired
          </span>
        }
      >
        Billing is intentionally not enabled in Phase 1. Forge Pro and Forge Team describe the intended tiers and are not purchasable; their
        extra features (backups, telemetry history, team roles) are planned and not built yet. Nothing on this page will charge you.
      </Notice>

      <section className="plans-usage panel">
        <div className="panel-head">
          <div>
            <h2>Your current plan: {currentPlan.name}</h2>
            <p>Usage is counted live from your workspace; limits come straight from your account.</p>
          </div>
          <Badge tone="accent">{currentPlan.priceLabel} / month</Badge>
        </div>
        <div className="plans-usage-grid">
          <div className="usage-row">
            <div className="usage-row-head">
              <span>Servers</span>
              <strong>
                {serversUsed} / {limits.servers}
              </strong>
            </div>
            <ProgressBar value={(serversUsed / limits.servers) * 100} tone={serversUsed >= limits.servers ? 'danger' : 'accent'} />
            <p className="usage-note">
              {serversUsed >= limits.servers
                ? 'You have reached the server limit. Delete a server to create another.'
                : `${limits.servers - serversUsed} server slot${limits.servers - serversUsed === 1 ? '' : 's'} left on ${currentPlan.name}.`}
            </p>
          </div>
          <div className="usage-row">
            <div className="usage-row-head">
              <span>Hosts</span>
              <strong>
                {hostsUsed} / {limits.hosts}
              </strong>
            </div>
            <ProgressBar value={(hostsUsed / limits.hosts) * 100} tone={hostsUsed >= limits.hosts ? 'danger' : 'accent'} />
            <p className="usage-note">
              {hostsUsed >= limits.hosts
                ? 'You have reached the host limit. Unpair a remote host to add another.'
                : `${limits.hosts - hostsUsed} host slot${limits.hosts - hostsUsed === 1 ? '' : 's'} left on ${currentPlan.name}.`}
            </p>
          </div>
          <div className="usage-facts usage-facts-vertical">
            <span>
              <MemoryStick size={14} aria-hidden="true" /> {limits.minMemoryMb}–{limits.maxMemoryMb} MB RAM per server
            </span>
            <span>
              <Package size={14} aria-hidden="true" /> Up to {limits.pluginsPerServer} plugins per server
            </span>
          </div>
        </div>
      </section>

      <div className="plans-grid plans-grid-page">
        {PLAN_LIST.map((plan) => {
          const current = plan.id === currentPlan.id;
          return (
            <PlanCard
              key={plan.id}
              plan={plan}
              current={current}
              action={
                current ? (
                  <button type="button" className="btn btn-secondary btn-block" disabled>
                    <Check size={16} aria-hidden="true" /> Your current plan
                  </button>
                ) : plan.id === 'free' ? (
                  <button type="button" className="btn btn-secondary btn-block" disabled>
                    Included with every account
                  </button>
                ) : (
                  <button type="button" className="btn btn-secondary btn-block" disabled title="Billing is not enabled yet">
                    <LockKeyhole size={15} aria-hidden="true" /> Not on sale yet
                  </button>
                )
              }
            />
          );
        })}
      </div>
      <p className="plans-footnote">
        <Info size={14} aria-hidden="true" /> Prices shown are planned monthly prices in USD and are not being collected. Paid-tier features
        marked “planned” do not exist in the product yet.
      </p>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Limits at a glance</h2>
            <p>The numbers the API actually enforces.</p>
          </div>
        </div>
        <div className="table-scroll">
          <table className="compare-table">
            <thead>
              <tr>
                <th scope="col">Limit</th>
                {PLAN_LIST.map((plan) => (
                  <th key={plan.id} scope="col" className={plan.id === currentPlan.id ? 'col-current' : ''}>
                    {plan.name}
                    {plan.id === currentPlan.id && <span className="col-current-tag">current</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {COMPARE_ROWS.map((row) => (
                <tr key={row.label}>
                  <th scope="row">
                    <span className="compare-label">
                      {row.icon} {row.label}
                    </span>
                  </th>
                  {PLAN_LIST.map((plan) => (
                    <td key={plan.id} className={plan.id === currentPlan.id ? 'col-current' : ''}>
                      {row.value(plan.id)}
                    </td>
                  ))}
                </tr>
              ))}
              <tr>
                <th scope="row">
                  <span className="compare-label">
                    <CreditCard size={15} aria-hidden="true" /> Monthly price (planned)
                  </span>
                </th>
                {PLAN_LIST.map((plan) => (
                  <td key={plan.id} className={plan.id === currentPlan.id ? 'col-current' : ''}>
                    {plan.priceLabel}
                  </td>
                ))}
              </tr>
              <tr>
                <th scope="row">
                  <span className="compare-label">
                    <LockKeyhole size={15} aria-hidden="true" /> Purchasable today
                  </span>
                </th>
                {PLAN_LIST.map((plan) => (
                  <td key={plan.id} className={plan.id === currentPlan.id ? 'col-current' : ''}>
                    {plan.id === 'free' ? (
                      <span className="cell-ok">
                        <Check size={15} aria-hidden="true" /> Default for all
                      </span>
                    ) : (
                      <span className="cell-no">
                        <X size={15} aria-hidden="true" /> Not on sale
                      </span>
                    )}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <div className="plans-notes-grid">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Enforced today</h2>
              <p>These limits are live in the API right now.</p>
            </div>
            <ShieldCheck size={19} aria-hidden="true" />
          </div>
          <ul className="check-list">
            {ENFORCED_TODAY.map((item) => (
              <li key={item}>
                <Check size={16} aria-hidden="true" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </section>
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Not built yet</h2>
              <p>Honest gaps you won’t find hidden in fine print.</p>
            </div>
            <Info size={19} aria-hidden="true" />
          </div>
          <ul className="check-list check-list-muted">
            {NOT_BUILT_YET.map((item) => (
              <li key={item}>
                <X size={16} aria-hidden="true" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

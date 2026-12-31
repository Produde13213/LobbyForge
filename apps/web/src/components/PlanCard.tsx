import type { ReactNode } from 'react';
import { Check, Minus } from 'lucide-react';
import type { PlanDefinition } from '@lobbyforge/shared';

export function PlanCard({
  plan,
  current = false,
  action,
}: {
  plan: PlanDefinition;
  current?: boolean;
  action?: ReactNode;
}) {
  const featured = plan.id === 'pro';
  return (
    <article className={`plan-card${featured ? ' plan-featured' : ''}${current ? ' plan-current' : ''}`}>
      <div className="plan-head">
        <div>
          <h3 className="plan-name">{plan.name}</h3>
          <p className="plan-tagline">{plan.tagline}</p>
        </div>
        <div className="plan-badges">
          {featured && <span className="plan-tag">Most popular</span>}
          {current && <span className="plan-tag plan-tag-current">Current plan</span>}
        </div>
      </div>
      <div className="plan-price">
        <span className="plan-amount">{plan.priceLabel}</span>
        <span className="plan-period">/ month</span>
      </div>
      <ul className="plan-features">
        {plan.features.map((feature) => (
          <li key={feature.label} className={feature.included ? '' : 'excluded'}>
            {feature.included ? <Check size={16} aria-hidden="true" /> : <Minus size={16} aria-hidden="true" />}
            <span>{feature.label}</span>
          </li>
        ))}
      </ul>
      {action && <div className="plan-action">{action}</div>}
    </article>
  );
}

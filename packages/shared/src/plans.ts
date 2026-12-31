import type { AccountLimits, PlanId } from './types.ts';

export interface PlanFeature {
  label: string;
  included: boolean;
}

export interface PlanDefinition {
  id: PlanId;
  name: string;
  tagline: string;
  priceMonthlyUsd: number;
  priceLabel: string;
  limits: AccountLimits;
  features: PlanFeature[];
  availableForPurchase: boolean;
}

/**
 * Product limits are real and enforced by the API. Billing is intentionally not
 * wired up in Phase 1, so every account starts on the Free plan.
 */
export const PLANS: Record<PlanId, PlanDefinition> = {
  free: {
    id: 'free',
    name: 'Free',
    tagline: 'Everything you need to run a server on your own PC.',
    priceMonthlyUsd: 0,
    priceLabel: '$0',
    limits: {
      hosts: 2,
      servers: 3,
      minMemoryMb: 512,
      maxMemoryMb: 4096,
      pluginsPerServer: 5,
    },
    features: [
      { label: '2 hosts (this PC + 1 remote host)', included: true },
      { label: '3 servers', included: true },
      { label: 'Up to 4 GB RAM per server', included: true },
      { label: 'Up to 5 plugins per server', included: true },
      { label: 'Playit.gg tunnel detection', included: true },
      { label: 'Community support', included: true },
      { label: 'Scheduled backups', included: false },
      { label: 'Priority support', included: false },
    ],
    availableForPurchase: true,
  },
  pro: {
    id: 'pro',
    name: 'Forge Pro',
    tagline: 'For communities running several servers across machines.',
    priceMonthlyUsd: 9,
    priceLabel: '$9',
    limits: {
      hosts: 5,
      servers: 15,
      minMemoryMb: 512,
      maxMemoryMb: 16384,
      pluginsPerServer: 100,
    },
    features: [
      { label: '5 hosts', included: true },
      { label: '15 servers', included: true },
      { label: 'Up to 16 GB RAM per server', included: true },
      { label: 'Unlimited plugins (fair use)', included: true },
      { label: 'Scheduled backups and restore', included: true },
      { label: 'Extended telemetry history', included: true },
      { label: 'Priority email support', included: true },
    ],
    availableForPurchase: false,
  },
  team: {
    id: 'team',
    name: 'Forge Team',
    tagline: 'For studios and communities with multiple operators.',
    priceMonthlyUsd: 29,
    priceLabel: '$29',
    limits: {
      hosts: 20,
      servers: 100,
      minMemoryMb: 512,
      maxMemoryMb: 32768,
      pluginsPerServer: 500,
    },
    features: [
      { label: '20 hosts', included: true },
      { label: '100 servers', included: true },
      { label: 'Up to 32 GB RAM per server', included: true },
      { label: 'Everything in Forge Pro', included: true },
      { label: 'Team roles and shared workspaces', included: true },
      { label: 'Audit log export', included: true },
      { label: 'Priority support with response target', included: true },
    ],
    availableForPurchase: false,
  },
};

export function getPlan(plan: PlanId | string | null | undefined): PlanDefinition {
  if (plan === 'pro' || plan === 'team') return PLANS[plan];
  return PLANS.free;
}

export const PLAN_LIST: PlanDefinition[] = [PLANS.free, PLANS.pro, PLANS.team];

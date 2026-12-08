/**
 * How much an agent or machine may do without its owner. Three levels, the
 * same names everywhere. What the network itself enforces for an agent is in
 * `networkScope`; the rest this wallet holds as a request for the owner.
 */

export type Level = 'ask' | 'limits' | 'own';

export const LEVELS: Record<Level, { name: string; says: string; protects: string }> = {
  ask: {
    name: 'Ask me every time',
    says: 'Every payment or action waits for you. Nothing happens without your approval.',
    protects: 'Protects against a wrong or hijacked agent. The network holds payments; for actions that move no money, only a wallet or runtime can hold them.',
  },
  limits: {
    name: 'Within limits I set',
    says: 'It acts alone inside your budget and list. Anything outside comes to you as a request.',
    protects: 'Protects against runaway spending: the network refuses anything over the limits. It does not protect what is inside them.',
  },
  own: {
    name: 'On its own',
    says: 'It acts without asking, up to what is in its wallet.',
    protects: 'Only the wallet’s balance limits it. You are responsible for what it does.',
  },
};

export const NEVER_WITHOUT_ME = ['add-payee', 'delegate', 'raise-limits'] as const;

export const HOLD_LAPSES_MS = 24 * 3_600_000;

export interface Scope {
  /** What it is for. */
  readonly uses: 'models' | 'pay';
  /** US dollars. */
  readonly perAction: number;
  readonly perDay: number;
  /** Accounts it may pay; empty means any. */
  readonly payees: string[];
}

export interface Policy {
  readonly level: Level;
  readonly scope: Scope;
  readonly expiresAt: number;
  /** Keep "never without me" actions even on its own (default). */
  readonly keepGuard: boolean;
}

export interface Action {
  readonly kind: 'pay' | 'model' | (typeof NEVER_WITHOUT_ME)[number];
  /** US dollars. */
  readonly amount: number;
  readonly payee?: string;
}

export type Decision =
  | { readonly verdict: 'allow' }
  | { readonly verdict: 'ask'; readonly why: string }
  | { readonly verdict: 'refuse'; readonly why: string };

export function decide(
  p: Policy,
  a: Action,
  ctx: { spentToday: number; walletBalance: number; status: 'active' | 'paused' | 'revoked'; now: number },
): Decision {
  // Pausing, revoking and the end date override every level.
  if (ctx.status !== 'active') return { verdict: 'refuse', why: `It is ${ctx.status}.` };
  if (ctx.now >= p.expiresAt) return { verdict: 'refuse', why: 'Its time has ended.' };
  const guarded = (NEVER_WITHOUT_ME as readonly string[]).includes(a.kind);
  if (guarded && (p.level !== 'own' || p.keepGuard)) return { verdict: 'ask', why: 'Only you may allow this.' };
  if (a.amount > ctx.walletBalance) return { verdict: 'refuse', why: 'Its wallet does not hold that much.' };
  if (p.level === 'own') return { verdict: 'allow' };
  if (p.level === 'ask') return { verdict: 'ask', why: 'You asked to approve every action.' };
  const s = p.scope;
  if (a.kind === 'pay' && s.uses === 'models') return { verdict: 'ask', why: 'It may only call models.' };
  if (a.amount > s.perAction) return { verdict: 'ask', why: 'Over the limit for one payment.' };
  if (ctx.spentToday + a.amount > s.perDay) return { verdict: 'ask', why: 'Over today’s budget.' };
  if (a.kind === 'pay' && s.payees.length && !s.payees.includes((a.payee ?? '').toLowerCase())) {
    return { verdict: 'ask', why: 'Not on its list of payees.' };
  }
  return { verdict: 'allow' };
}

/** A delegation is never wider or longer than the one above it. */
export function narrowed(parent: Policy, child: Policy): Policy {
  const rank: Record<Level, number> = { ask: 0, limits: 1, own: 2 };
  const payees = parent.scope.payees.length
    ? child.scope.payees.length
      ? child.scope.payees.filter((x) => parent.scope.payees.includes(x))
      : parent.scope.payees
    : child.scope.payees;
  return {
    level: rank[child.level] < rank[parent.level] ? child.level : parent.level,
    scope: {
      uses: parent.scope.uses === 'models' ? 'models' : child.scope.uses,
      perAction: Math.min(parent.scope.perAction, child.scope.perAction),
      perDay: Math.min(parent.scope.perDay, child.scope.perDay),
      payees,
    },
    expiresAt: Math.min(parent.expiresAt, child.expiresAt),
    keepGuard: parent.keepGuard || child.keepGuard,
  };
}

/** US dollars as the network's Terms carry money: millionths. */
export const microUsd = (usd: number) => String(Math.round(usd * 1_000_000));

/** The part of a policy the network enforces for an agent (Terms). */
export function networkScope(p: Policy) {
  const s = p.scope;
  const ceiling = '1000000000000000';
  const limits =
    p.level === 'own'
      ? { max_transaction_value: ceiling, max_daily_spend: ceiling }
      : { max_transaction_value: microUsd(s.perAction), max_daily_spend: microUsd(s.perDay) };
  return {
    ...limits,
    ...(p.level === 'ask' ? { step_up_above: '0' } : {}),
    ...(p.level === 'limits' ? { step_up_new_counterparty: true } : {}),
    ...(p.level !== 'own' && s.payees.length ? { allowed_counterparties: s.payees } : {}),
  };
}

export interface HeldAction {
  readonly id: string;
  readonly identity: string;
  readonly action: Action;
  readonly why: string;
  readonly at: number;
  readonly state: 'waiting' | 'approved' | 'refused';
}

export type HeldState = HeldAction['state'] | 'lapsed';

export const heldState = (h: HeldAction, now: number): HeldState =>
  h.state === 'waiting' && now - h.at >= HOLD_LAPSES_MS ? 'lapsed' : h.state;

/** An answer applies only to a request still waiting. */
export function answer(h: HeldAction, yes: boolean, now: number): HeldAction {
  const s = heldState(h, now);
  if (s !== 'waiting') throw new Error(s === 'lapsed' ? 'This request has lapsed.' : `Already ${s}.`);
  return { ...h, state: yes ? 'approved' : 'refused' };
}

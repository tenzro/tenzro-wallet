import { describe, expect, it } from 'vitest';
import type { AgentTerms } from 'tenzro-sdk';

import { checkCompletedTerms } from './agents';
import { parseTnzo } from './bytes';

const TERMS: AgentTerms = {
  controller_did: 'did:x',
  agent_name: 'Groceries',
  delegation_scope: { max_transaction_value: '2500000', max_daily_spend: '10000000', allowed_counterparties: [`0x${'ab'.repeat(20)}`] },
  serving_nodes: [{ machine_did: 'did:tenzro:machine:node1', operator_did: 'did:tenzro:human:op' }],
  min_distinct_operators: 1,
  expires_at_ms: 30 * 86_400_000,
};

describe('agent terms', () => {
  it('signs only terms the node completed without changing them', () => {
    const asked = TERMS;
    const completed = {
      ...asked,
      serving_nodes: asked.serving_nodes.map((n) => ({ ...n, dpop_jkt: 'jkt' })),
      delegation_scope: { ...asked.delegation_scope, allowed_chains: [] },
    };
    expect(() => checkCompletedTerms(asked, completed)).not.toThrow();
    expect(() =>
      checkCompletedTerms(asked, {
        ...completed,
        delegation_scope: { ...asked.delegation_scope, max_daily_spend: '99999999999999999999' },
      }),
    ).toThrow(/different terms/);
    expect(() => checkCompletedTerms(asked, { ...completed, controller_did: 'did:y' })).toThrow();
    expect(() => checkCompletedTerms(asked, undefined)).toThrow();
  });
});

describe('amounts', () => {
  it('parses TNZO to base units', () => {
    expect(parseTnzo('1')).toBe(10n ** 18n);
    expect(parseTnzo('0.000000000000000001')).toBe(1n);
    expect(() => parseTnzo('1.2.3')).toThrow();
    expect(() => parseTnzo('-1')).toThrow();
  });
});

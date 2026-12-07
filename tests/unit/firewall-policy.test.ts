import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { checkFirewallPolicy, type PolicySources } from '../../scripts/check-firewall-policy.ts';

/** Production firewall defaults (#77): the checker passes on the repo and catches each regression. */
const real: PolicySources = {
  mainTf: readFileSync('infrastructure/terraform/main.tf', 'utf8'),
  variablesTf: readFileSync('infrastructure/terraform/variables.tf', 'utf8'),
  siteYml: readFileSync('infrastructure/ansible/site.yml', 'utf8'),
  inventory: readFileSync('infrastructure/ansible/inventory.example.ini', 'utf8'),
};
const mutate = (key: keyof PolicySources, from: string | RegExp, to: string) => {
  const next = real[key].replace(from, to);
  expect(next, `mutation of ${key} must apply`).not.toBe(real[key]);
  return checkFirewallPolicy({ ...real, [key]: next });
};

describe('firewall policy', () => {
  it('the repository meets it', () => expect(checkFirewallPolicy(real)).toEqual([]));

  it('catches SSH open to the world by default', () => {
    expect(mutate('variablesTf', 'type        = list(string)\n  validation {\n    condition     = length(var.ssh_allowed_cidrs)',
      'type        = list(string)\n  default     = ["0.0.0.0/0", "::/0"]\n  validation {\n    condition     = length(var.ssh_allowed_cidrs)').join()).toMatch(/must not have a default/);
    expect(mutate('variablesTf', /default\s*=\s*false/, 'default     = true').join()).toMatch(/default to false/);
    expect(mutate('inventory', 'ssh_allowed_cidrs=["203.0.113.10/32"]', 'ssh_allowed_cidrs=["any"]').join()).toMatch(/example inventory/);
    expect(mutate('siteYml', "'any' not in ssh_allowed_cidrs", 'true').join()).toMatch(/assertion/);
    expect(mutate('mainTf', 'source_addresses = var.ssh_allowed_cidrs', 'source_addresses = ["0.0.0.0/0"]').join()).toMatch(/SSH ingress/);
  });

  it('catches unrestricted egress and extra ingress', () => {
    expect(mutate('mainTf', 'for_each = var.egress_tcp_ports', 'for_each = ["1-65535"]').join()).toMatch(/all ports|egress must be generated/);
    expect(mutate('variablesTf', '["53", "80", "443", "465", "587"]', '["1-65535"]').join()).toMatch(/single ports/);
    expect(mutate('mainTf', '["80", "443", "8883"]', '["80", "443", "8883", "5432"]').join()).toMatch(/exactly 80, 443 and 8883/);
    expect(mutate('siteYml', /direction: outgoing\n(\s*)policy: deny/, 'direction: outgoing\n$1policy: allow').join()).toMatch(/deny outgoing/);
  });
});

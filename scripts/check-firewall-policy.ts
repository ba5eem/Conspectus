/**
 * Production firewall policy invariants (#77). Reads the Terraform and Ansible sources (no plan, no host access):
 *   docker compose run --rm -T tools node scripts/check-firewall-policy.ts
 * - SSH ingress has no default and refuses a /0 source without the explicit ssh_open_to_internet opt-in.
 * - Public ingress is exactly 80, 443 and 8883.
 * - Egress is a list of single service ports: no port ranges, no "all ports" rules.
 * - The Ansible host firewall mirrors this: deny incoming and outgoing by default, egress port lists, and an
 *   assertion that refuses SSH from anywhere without the opt-in.
 */
import { readFileSync } from 'node:fs';

export interface PolicySources { mainTf: string; variablesTf: string; siteYml: string; inventory: string }

function block(src: string, header: string): string | null {
  const i = src.indexOf(header);
  if (i < 0) return null;
  let depth = 0;
  for (let j = src.indexOf('{', i); j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(i, j + 1);
  }
  return null;
}

const listDefault = (v: string | null) => {
  const m = v?.match(/default\s*=\s*\[([^\]]*)\]/);
  return m ? [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]) : null;
};

export function checkFirewallPolicy(s: PolicySources): string[] {
  const problems: string[] = [];
  const ssh = block(s.variablesTf, 'variable "ssh_allowed_cidrs"');
  if (!ssh) problems.push('terraform: variable ssh_allowed_cidrs is missing');
  else {
    if (/\bdefault\s*=/.test(ssh)) problems.push('terraform: ssh_allowed_cidrs must not have a default (management sources are chosen per deployment)');
    if (!/ssh_open_to_internet/.test(ssh) || !/\/0/.test(ssh)) problems.push('terraform: ssh_allowed_cidrs must refuse /0 sources unless ssh_open_to_internet is set');
  }
  const optIn = block(s.variablesTf, 'variable "ssh_open_to_internet"');
  if (!optIn || !/default\s*=\s*false/.test(optIn)) problems.push('terraform: ssh_open_to_internet must exist and default to false');

  const fw = block(s.mainTf, 'resource "digitalocean_firewall"');
  if (!fw) problems.push('terraform: digitalocean_firewall resource is missing');
  else {
    if (/1-65535|port_range\s*=\s*"all"/.test(fw)) problems.push('terraform: firewall rules must not open all ports');
    const sshRule = fw.match(/inbound_rule\s*\{[^}]*port_range\s*=\s*"22"[^}]*\}/);
    if (!sshRule || !/source_addresses\s*=\s*var\.ssh_allowed_cidrs/.test(sshRule[0])) problems.push('terraform: SSH ingress must come only from var.ssh_allowed_cidrs');
    const pub = fw.match(/for_each\s*=\s*\[([^\]]*)\]\s*content\s*\{\s*protocol\s*=\s*"tcp"[^}]*source_addresses\s*=\s*\["0\.0\.0\.0\/0"/);
    const pubPorts = pub ? [...pub[1].matchAll(/"(\d+)"/g)].map((x) => x[1]).sort() : [];
    if (pubPorts.join(',') !== '443,80,8883') problems.push(`terraform: public ingress must be exactly 80, 443 and 8883 (got ${pubPorts.join(',') || 'none'})`);
    if ((fw.match(/^\s*inbound_rule\s*\{|dynamic\s+"inbound_rule"/gm) ?? []).length !== 2) problems.push('terraform: only the SSH and public-port inbound rules are allowed');
    if (!/for_each\s*=\s*var\.egress_tcp_ports/.test(fw) || !/for_each\s*=\s*var\.egress_udp_ports/.test(fw)) problems.push('terraform: egress must be generated from egress_tcp_ports and egress_udp_ports');
  }
  for (const name of ['egress_tcp_ports', 'egress_udp_ports']) {
    const ports = listDefault(block(s.variablesTf, `variable "${name}"`));
    if (!ports) problems.push(`terraform: ${name} needs a default list`);
    else if (ports.some((p) => !/^\d{1,5}$/.test(p))) problems.push(`terraform: ${name} must list single ports (got ${ports.join(',')})`);
  }

  const yml = s.siteYml;
  if (!/direction:\s*incoming\s*\n\s*policy:\s*deny/.test(yml)) problems.push('ansible: ufw must deny incoming by default');
  if (!/direction:\s*outgoing\s*\n\s*policy:\s*deny/.test(yml)) problems.push('ansible: ufw must deny outgoing by default');
  if (!/loop:\s*"\{\{\s*egress_tcp_ports\s*\}\}"/.test(yml) || !/loop:\s*"\{\{\s*egress_udp_ports\s*\}\}"/.test(yml)) problems.push('ansible: outgoing allow rules must come from egress_tcp_ports and egress_udp_ports');
  if (!/ansible\.builtin\.assert:[\s\S]*ssh_open_to_internet[\s\S]*'any' not in ssh_allowed_cidrs/.test(yml)) problems.push('ansible: an assertion must refuse SSH from anywhere without ssh_open_to_internet');
  if (!/ssh_open_to_internet:\s*false/.test(yml)) problems.push('ansible: ssh_open_to_internet must default to false');
  const inv = s.inventory.match(/^ssh_allowed_cidrs\s*=\s*(.*)$/m)?.[1] ?? '';
  if (/"any"|\/0"/.test(inv)) problems.push('ansible: the example inventory must not allow SSH from anywhere');
  return problems;
}

if (import.meta.main) {
  const problems = checkFirewallPolicy({
    mainTf: readFileSync('infrastructure/terraform/main.tf', 'utf8'),
    variablesTf: readFileSync('infrastructure/terraform/variables.tf', 'utf8'),
    siteYml: readFileSync('infrastructure/ansible/site.yml', 'utf8'),
    inventory: readFileSync('infrastructure/ansible/inventory.example.ini', 'utf8'),
  });
  if (problems.length) { for (const p of problems) console.error(`✗ ${p}`); process.exit(1); }
  console.log('Firewall policy: OK (management SSH sources only, public 80/443/8883, egress limited to service ports)');
}

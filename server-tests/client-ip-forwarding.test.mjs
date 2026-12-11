import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Cloudflare publishes its edge ranges at https://www.cloudflare.com/ips (checked 8 December 2026).
const CLOUDFLARE = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15',
  '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22', '2400:cb00::/32', '2606:4700::/32',
  '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'];
const MIRROR = ['135.126.63.35/32', '2a14:6e40:6:758::1/128'];

test('the mirror takes the player address only from Cloudflare and passes it to the backend', () => {
  const script = readFileSync('deployment/mirror-proxy/render-config.sh', 'utf8');
  const proxies = script.match(/^CDN_PROXIES=\$\{ROYAL_CDN_PROXIES:-([^}]+)\}$/m)?.[1].split(' ');
  assert.deepEqual(proxies, CLOUDFLARE);
  assert.match(script, /trusted_proxies static %s\\n\\t\\tclient_ip_headers CF-Connecting-IP\\n\\t\\ttrusted_proxies_strict/);
  const proxyLines = script.split('\n').filter(line => line.includes('reverse_proxy'));
  assert.equal(proxyLines.length, 2);
  for (const line of proxyLines) assert.ok(line.includes('header_up X-Forwarded-For {client_ip}'), line);
});

test('the backend trusts the forwarded player address only from the mirror', () => {
  const caddyfile = readFileSync('deployment/Caddyfile', 'utf8');
  const trusted = caddyfile.match(/^\s*trusted_proxies static (.+)$/m)?.[1].trim().split(/\s+/);
  assert.deepEqual(trusted, MIRROR);
  assert.match(caddyfile, /^\s*client_ip_headers X-Forwarded-For$/m);
  assert.match(caddyfile, /^\s*trusted_proxies_strict$/m);
  // Only the address comes from the mirror: the scheme and host stay the backend's own,
  // otherwise a plain-HTTP request to the mirror would make the game redirect to HTTPS.
  const upstreams = [...caddyfile.matchAll(/reverse_proxy (\S+) \{\n\s*header_up X-Forwarded-For \{client_ip\}\n\s*header_up X-Forwarded-Proto \{scheme\}\n\s*header_up X-Forwarded-Host \{host\}\n\s*\}/g)].map(match => match[1]);
  assert.deepEqual(upstreams, ['royal-ai-api:2580', 'payments:2570', 'payments:2570', 'payments:2570', 'game:2567']);
  assert.equal(caddyfile.match(/reverse_proxy/g).length, upstreams.length);
});

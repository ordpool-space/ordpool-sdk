#!/usr/bin/env node
/**
 * Fails when a Chrome net log shows traffic that left the machine, and, with
 * an allowlist, when anything tried to reach a host not on it.
 *
 *   node scripts/check-net-log.mjs <dir> [--allow <hosts-file>]
 *
 * The hosts file is versioned with the consumer: one host per line, `#` starts
 * a comment. Every URL request to a host outside it fails the run, whether it
 * left, failed in the browser, or was fulfilled or aborted by a Playwright
 * route (`attempts` in net-log.ts). Loopback and the hosts the launch let
 * through count as listed. Every run prints the attempts by host.
 *
 * Reads every `*.json` net log in <dir> (written by `launchWalletContext` when
 * ORDPOOL_E2E_NET_LOG_DIR is set), checks each against the hosts the launch
 * let through (`reachableHosts()`, from the same environment the run used),
 * and prints per file the leaks, the URL requests that failed inside the
 * browser, and the UDP probes (see e2e/playwright/net-log.ts for what each
 * means). Exit 1 on any leak, and on a directory with no net log or no
 * directory at all: a gate that read nothing proves nothing. The directory is
 * created by the first launch that writes a log, so it is missing when the run
 * failed before any browser started.
 *
 * It reads the compiled helpers in dist-e2e/, so it runs wherever the
 * package is installed, in this repo and in a consumer.
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { parseNetLog, checkNetLog } = require('../dist-e2e/playwright/net-log.js');
const { reachableHosts } = require('../dist-e2e/playwright/launch-wallet-context.js');

const args = process.argv.slice(2);
const allowAt = args.indexOf('--allow');
const allowFile = allowAt === -1 ? null : args[allowAt + 1];
const dir = args.find((a, i) => a !== '--allow' && (allowAt === -1 || i !== allowAt + 1));
if (!dir || (allowAt !== -1 && !allowFile)) {
  console.error('usage: node scripts/check-net-log.mjs <dir> [--allow <hosts-file>]');
  process.exit(2);
}
if (allowFile && !existsSync(allowFile)) {
  console.error(`${allowFile}: no such hosts file. Nothing was checked.`);
  process.exit(2);
}
/** The hosts a run may try to reach, from the versioned file: one per line, `#` comments. */
const allowed = allowFile
  ? new Set(readFileSync(allowFile, 'utf8').split('\n').map((l) => l.replace(/#.*/, '').trim().toLowerCase()).filter(Boolean))
  : null;

if (!existsSync(dir)) {
  console.error(`${dir}: no such directory, so no browser wrote a net log. Either the run failed before its first browser launch, or ORDPOOL_E2E_NET_LOG_DIR was not set for it. Nothing was checked.`);
  process.exit(1);
}

const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
if (files.length === 0) {
  console.error(`${dir}: no net log. The launches did not write one (is ORDPOOL_E2E_NET_LOG_DIR set for the run?).`);
  process.exit(1);
}

const hosts = reachableHosts();
console.log(`reachable hosts: ${hosts.join(', ')}`);

/** `['a', 'b', 'a']` -> `['2  a', '1  b']`, most frequent first. */
function tally(lines) {
  const counts = new Map();
  for (const l of lines) counts.set(l, (counts.get(l) ?? 0) + 1);
  return [...counts].sort((x, y) => y[1] - x[1]).map(([l, n]) => `${String(n).padStart(4)}  ${l}`);
}

let leaks = 0;
const blockedAll = [];
const probesAll = [];
const attemptedHosts = [];
for (const f of files) {
  const report = checkNetLog(parseNetLog(readFileSync(join(dir, f), 'utf8')), hosts);
  console.log(`${f}: ${report.leaks.length} left the machine, ${report.attempts.length} attempts, ${report.blocked.length} blocked in the browser, ${report.probes.length} UDP probes`);
  for (const l of tally(report.leaks)) console.log(`  LEAK ${l}`);
  leaks += report.leaks.length;
  blockedAll.push(...report.blocked.map((b) => b.replace(/^(\S+ \S+?:\/\/[^/]+).*/, '$1')));
  probesAll.push(...report.probes);
  attemptedHosts.push(...report.attempts.map((a) => new URL(a).hostname.toLowerCase()));
}

console.log(`\nattempts by host, routed and blocked included (${attemptedHosts.length}):`);
for (const l of tally(attemptedHosts)) console.log(l);
const unlisted = allowed ? [...new Set(attemptedHosts)].filter((h) => !allowed.has(h)).sort() : [];
if (allowed) {
  console.log(`\nhosts tried and not in ${allowFile} (${unlisted.length}):`);
  for (const h of unlisted) console.log(`  NOT ALLOWED ${h}`);
}

console.log(`\nblocked in the browser, by origin (${blockedAll.length}):`);
for (const l of tally(blockedAll)) console.log(l);
console.log(`\nUDP probes, no datagram sent (${probesAll.length}):`);
for (const l of tally(probesAll)) console.log(l);
console.log(`\n${files.length} net logs, ${leaks} requests left the machine.`);
process.exit(leaks === 0 && unlisted.length === 0 ? 0 : 1);

/**
 * @test-kind unit
 * Real:   slotPorts, slotPrefix, slotEnv, stackPort, stackContainers, MAX_SLOTS_SUPPORTED, regtestServiceUrls,
 *         reachableHosts, the compose files and bootstrap scripts as they are on disk
 * Faked:  nothing; every environment is a plain object passed in
 * Proves: slot 0 publishes the ports a CI runner uses, slot N moves every host port by 10 N, no two services of
 *         any supported slots share a port, the compose files and scripts publish only env-driven host ports
 *         without a default, both stacks start bitcoind and rbitcoin with the same commands and end without
 *         rbitcoin's connection to bitcoind's removals, every registry image is pinned by digest, and the service URLs the helpers and the
 *         browser launch read follow the slot
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { regtestServiceUrls } from './regtest/regtest-helpers';
import {
  MAX_SLOTS_SUPPORTED,
  SLOT_PORT_ENV,
  slotEnv,
  slotPorts,
  slotPrefix,
  chainStack,
  esploraServer,
  esploraUrl,
  stackContainers,
  stackPort,
  type StackService,
} from './stack-ports';

/** Slot 0's ports, written out: the ports a single CI runner has always published. */
const SLOT_0 = {
  bitcoindRpc: 18443,
  bitcoindP2p: 18444,
  zmqRawBlock: 28332,
  zmqRawTx: 28333,
  electrs: 3010,
  rbitcoin: 3011,
  rbitcoinHealth: 9332,
  ord: 8080,
  ordStock: 8081,
  ordpoolBackend: 8999,
  feesStub: 8998,
  mariadb: 3306,
  redis: 6379,
  harness: 4500,
  app: 4200,
  appBackend: 9998,
};

describe('slotPorts', () => {
  it('slot 0 is the CI runner layout', () => {
    expect(slotPorts(0)).toEqual(SLOT_0);
  });

  it('slot 3 moves every host port by 30', () => {
    const p = slotPorts(3);
    expect(p.electrs).toBe(3040);
    expect(p.ord).toBe(8110);
    expect(p.ordStock).toBe(8111);
    expect(p.bitcoindRpc).toBe(18473);
    expect(p.harness).toBe(4530);
    expect(p.app).toBe(4230);
    expect(p.feesStub).toBe(9028);
    expect(p.ordpoolBackend).toBe(9029);
    expect(p.mariadb).toBe(3336);
  });

  it('gives no two services of slots 0..29 the same port, and stops there', () => {
    expect(MAX_SLOTS_SUPPORTED).toBe(30);
    const seen = new Map<number, string>();
    for (let slot = 0; slot < 30; slot++) {
      for (const [service, port] of Object.entries(slotPorts(slot))) {
        const where = `slot ${slot} ${service}`;
        expect(seen.get(port) ?? where).toBe(where);
        seen.set(port, where);
      }
    }
    expect(seen.size).toBe(30 * Object.keys(SLOT_0).length);
    // Slot 30's app port would be slot 0's harness port.
    expect(() => slotPorts(30)).toThrow('slot 30 is outside 0..29, the slots the port layout supports');
    expect(() => slotPorts(-1)).toThrow('slot -1 is outside 0..29');
    expect(() => slotPorts(1.5)).toThrow('slot 1.5 is outside 0..29');
  });
});

describe('slotPrefix and slotEnv', () => {
  it('slot 0 keeps the compose default prefix, every other slot gets its own', () => {
    expect(slotPrefix(0)).toBe('ordpool-e2e');
    expect(slotPrefix(1)).toBe('ordpool-e2e-s1');
    expect(slotPrefix(12)).toBe('ordpool-e2e-s12');
  });

  it('names the containers per compose file', () => {
    expect(stackContainers('ordpool-e2e-s2', 'regtest')).toEqual({
      bitcoind: 'ordpool-e2e-s2-bitcoind',
      electrs: 'ordpool-e2e-s2-electrs',
      ord: 'ordpool-e2e-s2-cat21-ord',
      ordStock: 'ordpool-e2e-s2-ord-stock',
      mariadb: 'ordpool-e2e-s2-mariadb',
      redis: 'ordpool-e2e-s2-redis',
    });
    expect(stackContainers('ordpool-e2e', 'consumer').bitcoind).toBe('ordpool-e2e-consumer-bitcoind');
  });

  it('exports the slot, the prefix, every host port and the container names', () => {
    expect(slotEnv(2, 'consumer')).toEqual({
      E2E_SLOT: '2',
      E2E_PREFIX: 'ordpool-e2e-s2',
      REGTEST_BITCOIND_CONTAINER: 'ordpool-e2e-s2-consumer-bitcoind',
      REGTEST_ORD_CONTAINER: 'ordpool-e2e-s2-consumer-cat21-ord',
      REGTEST_ORD_STOCK_CONTAINER: 'ordpool-e2e-s2-consumer-ord-stock',
      E2E_BITCOIND_RPC_HOST_PORT: '18463',
      E2E_BITCOIND_P2P_HOST_PORT: '18464',
      E2E_ZMQ_RAWBLOCK_HOST_PORT: '28352',
      E2E_ZMQ_RAWTX_HOST_PORT: '28353',
      E2E_ELECTRS_HOST_PORT: '3030',
      E2E_RBITCOIN_HOST_PORT: '3031',
      E2E_RBITCOIN_HEALTH_HOST_PORT: '9352',
      ESPLORA_SERVER: 'rbitcoin',
      E2E_ESPLORA_HOST_PORT: '3031',
      E2E_ESPLORA_SOCKET: '/run/esplora/esplora.sock',
      E2E_ORD_HOST_PORT: '8100',
      E2E_ORD_STOCK_HOST_PORT: '8101',
      E2E_ORDPOOL_BACKEND_HOST_PORT: '9019',
      E2E_FEES_STUB_PORT: '9018',
      E2E_MARIADB_HOST_PORT: '3326',
      E2E_REDIS_HOST_PORT: '6399',
      E2E_HARNESS_PORT: '4520',
      E2E_APP_PORT: '4220',
      E2E_APP_BACKEND_PORT: '10018',
    });
    expect(slotEnv(0).REGTEST_BITCOIND_CONTAINER).toBe('ordpool-e2e-bitcoind');
  });
});

describe('esploraServer', () => {
  it.each([[{}, 'rbitcoin'], [{ ESPLORA_SERVER: '' }, 'rbitcoin'], [{ ESPLORA_SERVER: 'rbitcoin' }, 'rbitcoin'], [{ ESPLORA_SERVER: 'electrs' }, 'electrs']])(
    '%j chooses %s', (env, server) => { expect(esploraServer(env)).toBe(server); });

  it.each(['Electrs', 'mempool', ' rbitcoin'])('refuses "%s"', (name) => {
    expect(() => esploraServer({ ESPLORA_SERVER: name })).toThrow(`ESPLORA_SERVER=${name} is no Esplora server of the stack, use rbitcoin or electrs`);
  });

  it('a slot that chose electrs hands its port to everything that asks the chain', () => {
    const env = slotEnv(2, 'regtest', 'electrs');
    expect([env.ESPLORA_SERVER, env.E2E_ESPLORA_HOST_PORT, env.E2E_ESPLORA_SOCKET, chainStack(env).urls.esplora]).toEqual(['electrs', '3030', '', 'http://localhost:3030']);
  });
});

describe('stackPort', () => {
  it('reads the slot variable', () => {
    expect(stackPort('ord', { E2E_ORD_HOST_PORT: '8100' })).toBe(8100);
  });

  it.each([[{}], [{ E2E_ORD_HOST_PORT: '' }]])('has no default: %j names the variable and the command that starts a stack', (env) => {
    expect(() => stackPort('ord', env)).toThrow('No regtest stack named: E2E_ORD_HOST_PORT is not set. Start your own and take its names from it: `node scripts/e2e-slots.mjs run -- <command>`');
  });

  it('refuses a value that is not a TCP port', () => {
    expect(() => stackPort('electrs', { E2E_ELECTRS_HOST_PORT: '30x0' })).toThrow('E2E_ELECTRS_HOST_PORT=30x0 is not a TCP port');
    expect(() => stackPort('electrs', { E2E_ELECTRS_HOST_PORT: '70000' })).toThrow('E2E_ELECTRS_HOST_PORT=70000 is not a TCP port');
  });
});

describe('regtestServiceUrls', () => {
  it('follows the slot environment', () => {
    expect(regtestServiceUrls(slotEnv(2))).toEqual({
      esplora: 'http://localhost:3031',
      ord: 'http://localhost:8100',
      ordStock: 'http://localhost:8101',
      ordpoolBackend: 'http://localhost:9019',
      feesStub: 'http://localhost:9018',
      harness: 'http://localhost:4520',
      app: 'http://localhost:4220',
      appBackend: 'http://localhost:10018',
    });
  });

  it('keeps an explicit REGTEST_*_URL over the slot port', () => {
    const urls = regtestServiceUrls({ ...slotEnv(2), REGTEST_ORD_URL: 'http://ord.regtest.test:18080' });
    expect(urls.ord).toBe('http://ord.regtest.test:18080');
    expect(urls.esplora).toBe('http://localhost:3031');
  });
});

describe('chainStack', () => {
  const whole = slotEnv(2);
  const PARTS = {
    REGTEST_BITCOIND_CONTAINER: 'REGTEST_BITCOIND_CONTAINER', REGTEST_ORD_CONTAINER: 'REGTEST_ORD_CONTAINER', REGTEST_ORD_STOCK_CONTAINER: 'REGTEST_ORD_STOCK_CONTAINER',
    E2E_ESPLORA_HOST_PORT: 'E2E_ESPLORA_HOST_PORT (or REGTEST_ESPLORA_URL)', E2E_ORD_HOST_PORT: 'E2E_ORD_HOST_PORT (or REGTEST_ORD_URL)',
    E2E_ORD_STOCK_HOST_PORT: 'E2E_ORD_STOCK_HOST_PORT (or REGTEST_ORD_STOCK_URL)',
  };

  it('the names and addresses of one slot', () => {
    expect(chainStack(whole)).toEqual({
      containers: { bitcoind: 'ordpool-e2e-s2-bitcoind', ord: 'ordpool-e2e-s2-cat21-ord', ordStock: 'ordpool-e2e-s2-ord-stock' },
      urls: { esplora: 'http://localhost:3031', ord: 'http://localhost:8100', ordStock: 'http://localhost:8101' },
    });
  });

  it('nothing set: every missing part is named', () => {
    expect(() => chainStack({})).toThrow(`No regtest stack named: ${Object.values(PARTS).join(', ')} are not set.`);
  });

  it.each(Object.entries(PARTS))('all but %s: half a stack is none', (name, told) => {
    expect(() => chainStack({ ...whole, [name]: undefined })).toThrow(`No regtest stack named: ${told} is not set.`);
    expect(() => regtestServiceUrls({ ...whole, [name]: undefined }).esplora).toThrow('No regtest stack named');
  });

  it.each([['rbitcoin', 'http://localhost:3031'], ['electrs', 'http://localhost:3030']] as const)('esploraUrl is the address of the chosen server: %s', (server, url) => {
    expect(esploraUrl(slotEnv(2, 'regtest', server))).toBe(url);
    expect(esploraUrl({ ...slotEnv(2, 'regtest', server), REGTEST_ESPLORA_URL: 'http://esplora.regtest.test:1' })).toBe('http://esplora.regtest.test:1');
    expect(() => esploraUrl({ ...slotEnv(2, 'regtest', server), REGTEST_ORD_CONTAINER: undefined })).toThrow('No regtest stack named');
  });

  it('a whole URL stands in for the port', () => {
    expect(chainStack({ ...whole, E2E_ORD_HOST_PORT: undefined, REGTEST_ORD_URL: 'http://ord.regtest.test:18080' }).urls.ord).toBe('http://ord.regtest.test:18080');
  });
});

describe('the compose files and scripts', () => {
  const e2eDir = __dirname;
  const files = [
    'docker-compose.regtest.yml',
    'docker-compose.consumer-environment.yml',
  ];
  const slotPortNames = new Set<string>(Object.values(SLOT_PORT_ENV));

  it.each(files)('%s runs cat21-ord without HTML, as production does, and the stock ord with it', (file) => {
    const text = fs.readFileSync(path.join(e2eDir, file), 'utf8');
    const ords = [...text.matchAll(/^    command:\n((?: {6}.*\n)+)/gm)].map((m) => m[1]).filter((c) => /^ {6}- ord$/m.test(c));
    expect(ords.map((c) => ({ cats: c.includes('- --index-cat21\n'), noHtml: c.includes('- --disable-html\n') })))
      .toEqual([{ cats: true, noHtml: true }, { cats: false, noHtml: false }]);
  });

  /** What the specs of this repo prove about the chain holds for the stack of the apps only while both start the same. */
  it.each(['bitcoind', 'rbitcoin'])('both stacks start %s with the same command and environment', (service) => {
    const [own, consumer] = files.map((file) => {
      const text = fs.readFileSync(path.join(e2eDir, file), 'utf8').replace(/^ *#.*\n/gm, '');
      const block = new RegExp(`^  ${service}:\\n((?: {4}.*\\n|\\n)+)`, 'm').exec(text)?.[1] ?? '';
      return ['environment', 'command'].map((key) => new RegExp(`^    ${key}:\\n((?: {6}.*\\n)+)`, 'm').exec(block)?.[1].trim().split(/\n\s*/));
    });
    expect(own[1]?.length).toBeGreaterThan(10);
    expect(consumer).toEqual(own);
    expect(own.flat()).toContain({ bitcoind: '- -zmqpubsequence=tcp://0.0.0.0:28334', rbitcoin: '- CORE_ZMQ_PORT=28334' }[service]);
  });

  it.each([
    ['regtest-bootstrap.sh', 'bash "$(dirname "$0")/check-core-zmq.sh" "${E2E_PREFIX}-rbitcoin" >&2', 'docker-compose.regtest.yml'],
    ['consumer-environment-bootstrap.sh', 'bash "$HERE/check-core-zmq.sh" "${E2E_PREFIX}-consumer-rbitcoin" >&2', 'docker-compose.consumer-environment.yml'],
  ])('%s ends unless rbitcoin follows the removals of bitcoind', (script, call, file) => {
    const lines = fs.readFileSync(path.join(e2eDir, script), 'utf8').split('\n');
    expect(lines).toContain('set -euo pipefail');
    expect(lines).toContain(call);
    const container = /\}(-[a-z-]*rbitcoin)"/.exec(call)?.[1];
    expect(fs.readFileSync(path.join(e2eDir, file), 'utf8')).toMatch(new RegExp(`^    container_name: \\S.*\\}${container}$`, 'm'));
  });

  it.each(files)('%s publishes only host ports from the slot variables, with no default', (file) => {
    const text = fs.readFileSync(path.join(e2eDir, file), 'utf8');
    const mappings = [...text.matchAll(/^\s*- "(?:127\.0\.0\.1:)?([^"]+):(\d+)"/gm)];
    expect(mappings.length).toBeGreaterThan(3);
    for (const [, host] of mappings) {
      const m = /^\$\{(E2E_[A-Z0-9_]+):\?no slot, use scripts\/e2e-slots\.mjs run\}$/.exec(host);
      if (!m) throw new Error(`${file}: host port "${host}" is not \${E2E_*:?<message>}`);
      if (!slotPortNames.has(m[1])) throw new Error(`${file}: ${m[1]} is no slot port variable`);
    }
  });

  it('every compose file publishes its ports on the loopback address only', () => {
    const composeFiles = fs.readdirSync(e2eDir).filter((f) => /^docker-compose.*\.yml$/.test(f));
    const published = composeFiles.flatMap((file) => {
      const text = fs.readFileSync(path.join(e2eDir, file), 'utf8');
      return [...text.matchAll(/^( *)ports:\n((?:\1 .*\n)+)/gm)]
        .flatMap(([, , entries]) => entries.split('\n').map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('#')))
        .map((entry) => ({ file, entry }));
    });
    expect(new Set(published.map((p) => p.file))).toEqual(new Set(files));
    expect(published.filter((p) => !p.entry.startsWith('- "127.0.0.1:${'))).toEqual([]);
  });

  /** `?` instead of `:?`: the socket is empty on purpose with electrs, and only a value that is not set stops compose. */
  it.each(files)('%s has no default for a variable of the slot', (file) => {
    const text = fs.readFileSync(path.join(e2eDir, file), 'utf8');
    expect(text.replace('${E2E_ESPLORA_SOCKET?no slot, use scripts/e2e-slots.mjs run}', '').match(/\$\{E2E_[A-Z0-9_]+(?!:\?)[^A-Z0-9_].*/g)).toBeNull();
    expect(/^name: (.*)$/m.exec(text)?.[1]).toMatch(/^\$\{E2E_PREFIX:\?no slot, use scripts\/e2e-slots\.mjs run\}-(regtest|consumer)$/);
  });

  it.each(files)('%s names every container after E2E_PREFIX', (file) => {
    const text = fs.readFileSync(path.join(e2eDir, file), 'utf8');
    const names = [...text.matchAll(/container_name: (.+)$/gm)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(1);
    for (const n of names) expect(n.startsWith('${E2E_PREFIX:?no slot, use scripts/e2e-slots.mjs run}-') && n).toBe(n);
  });

  /**
   * A bind mount resolves its host path inside the Docker VM, and a VM that
   * shares only some host directories (colima: /var/folders, not /Users) mounts
   * an empty directory for a checkout elsewhere, silently. Files reach a
   * container through a build context (sent over the API) instead.
   */
  const composeFiles = fs.readdirSync(e2eDir).filter((f) => /^docker-compose\..*\.yml$/.test(f)).sort();

  it('every compose file is checked for host paths', () => {
    expect(composeFiles).toEqual([
      'docker-compose.consumer-environment.yml',
      'docker-compose.consumer-gha-cache.yml',
      'docker-compose.gha-cache-ro.yml',
      'docker-compose.gha-cache.yml',
      'docker-compose.regtest.yml',
    ]);
  });

  it('every image taken from a registry is pinned by its digest', () => {
    const taken = composeFiles.flatMap((file) =>
      [...fs.readFileSync(path.join(e2eDir, file), 'utf8').matchAll(/^\s*(?:image:|FROM)\s+(\S+)/gm)]
        .map(([, image]) => image)
        // An image built here carries the slot's prefix.
        .filter((image) => !image.startsWith('${E2E_PREFIX'))
        .map((image) => `${file} ${image}`));
    expect(taken.length).toBeGreaterThan(0);
    expect(taken.filter((image) => !/:[\w.-]+@sha256:[0-9a-f]{64}$/.test(image))).toEqual([]);
  });

  it.each(composeFiles)('%s mounts named volumes only, no host path', (file) => {
    const text = fs.readFileSync(path.join(e2eDir, file), 'utf8');
    expect(/type:\s*bind/.exec(text)?.[0] ?? null).toBe(null);
    const declared = new Set([...(/^volumes:\n((?:[ \t]+\S.*\n?)*)/m.exec(text)?.[1] ?? '').matchAll(/^ {2}([\w.-]+):/gm)].map((m) => m[1]));
    const serviceVolumes = [...text.matchAll(/^ {4}volumes:\n((?:\s*#.*\n| {6}- .*\n)*)/gm)]
      .flatMap((m) => [...m[1].matchAll(/^ {6}- ([^:\s]+):/gm)].map((v) => v[1]));
    for (const source of serviceVolumes) {
      expect(`${file}: ${source} is ${declared.has(source) ? 'a named volume' : 'a host path'}`)
        .toBe(`${file}: ${source} is a named volume`);
    }
  });

  it.each(['regtest-bootstrap.sh', 'consumer-environment-bootstrap.sh'])('%s takes its ports from the slot and names none', (file) => {
    const text = fs.readFileSync(path.join(e2eDir, file), 'utf8');
    expect(text).toContain('use_stack_slot');
    const literal = /localhost:\d|:-\d{4}\}/.exec(text);
    expect(literal?.[0] ?? null).toBe(null);
  });
});

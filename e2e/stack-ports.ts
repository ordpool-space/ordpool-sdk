/**
 * The host ports and names of one regtest stack, derived from its slot.
 *
 * A machine runs at most `ORDPOOL_E2E_MAX_STACKS` stacks at once (see
 * `stack-slots.ts`). Each holds one slot `N`, and everything the stack
 * publishes on the host comes from `N`:
 *
 *     host port = SLOT_PORT_BASES[service] + N * SLOT_PORT_STRIDE
 *     E2E_PREFIX = N === 0 ? 'ordpool-e2e' : `ordpool-e2e-s${N}`
 *
 * Slot 0 publishes the ports and names a single CI runner uses (rbitcoin 3011,
 * cat21-ord 8080, `ordpool-e2e-bitcoind`, ...), so a runner, which only ever
 * holds slot 0, keeps them.
 *
 * Container-internal ports stay fixed (bitcoind 18443, rbitcoin 3000, ord 8080
 * inside its container): only the host side of a `ports:` mapping moves, and
 * nothing outside the stack ever reaches a container port directly.
 *
 * Pure: no IO, so a spec, a config file, a `.mjs` script and the allocator
 * all read the same answer.
 */

/** Every host port a stack, its harness or its consumer app publishes. */
export type StackService =
  | 'bitcoindRpc'
  | 'bitcoindP2p'
  | 'zmqRawBlock'
  | 'zmqRawTx'
  | 'electrs'
  | 'rbitcoin'
  | 'rbitcoinHealth'
  | 'ord'
  | 'ordStock'
  | 'ordpoolBackend'
  | 'feesStub'
  | 'mariadb'
  | 'redis'
  | 'harness'
  | 'app'
  | 'appBackend';

/**
 * Slot 0's host port per service: the ports a single CI runner publishes.
 *
 * - `ordpoolBackend` and `feesStub` are different services that both answered
 *   on 8999 by default. The real ordpool backend (compose profile
 *   `ordpool-backend`) keeps 8999, the port cubes' regtest build compiles in;
 *   the fees stub, which every consumer lane starts with an explicit `PORT`,
 *   takes 8998. Both can then run in one stack.
 * - `app` is a consumer's static app server, `appBackend` its own backend
 *   process (cat21-indexer's NestJS). One value for every consumer, so two
 *   consumers' lanes in two slots never meet.
 */
export const SLOT_PORT_BASES: Readonly<Record<StackService, number>> = {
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

/** How far one slot's ports sit from the previous slot's. */
export const SLOT_PORT_STRIDE = 10;

/**
 * The environment variable that carries each service's host port. The compose
 * files, the bootstrap scripts, `regtestServiceUrls` and the fixtures server
 * read these names.
 */
export const SLOT_PORT_ENV: Readonly<Record<StackService, string>> = {
  bitcoindRpc: 'E2E_BITCOIND_RPC_HOST_PORT',
  bitcoindP2p: 'E2E_BITCOIND_P2P_HOST_PORT',
  zmqRawBlock: 'E2E_ZMQ_RAWBLOCK_HOST_PORT',
  zmqRawTx: 'E2E_ZMQ_RAWTX_HOST_PORT',
  electrs: 'E2E_ELECTRS_HOST_PORT',
  rbitcoin: 'E2E_RBITCOIN_HOST_PORT',
  rbitcoinHealth: 'E2E_RBITCOIN_HEALTH_HOST_PORT',
  ord: 'E2E_ORD_HOST_PORT',
  ordStock: 'E2E_ORD_STOCK_HOST_PORT',
  ordpoolBackend: 'E2E_ORDPOOL_BACKEND_HOST_PORT',
  feesStub: 'E2E_FEES_STUB_PORT',
  mariadb: 'E2E_MARIADB_HOST_PORT',
  redis: 'E2E_REDIS_HOST_PORT',
  harness: 'E2E_HARNESS_PORT',
  app: 'E2E_APP_PORT',
  appBackend: 'E2E_APP_BACKEND_PORT',
};

/** The servers that can answer the Esplora routes of a stack. */
export const ESPLORA_SERVERS = ['rbitcoin', 'electrs'] as const;
export type EsploraServer = (typeof ESPLORA_SERVERS)[number];
/** Names the server the stack's helpers, stubs and wallets ask. */
export const ESPLORA_SERVER_ENV = 'ESPLORA_SERVER';
/** The host port of that server, for whatever asks it without caring which one it is. */
export const ESPLORA_PORT_ENV = 'E2E_ESPLORA_HOST_PORT';
/**
 * The unix socket the ordpool backend reads that server over, inside its
 * container: rbitcoin serves the routes the backend needs on its socket only.
 * Empty for electrs, which serves them over HTTP.
 */
export const ESPLORA_SOCKET_ENV = 'E2E_ESPLORA_SOCKET';
const ESPLORA_SOCKET: Readonly<Record<EsploraServer, string>> = { rbitcoin: '/run/esplora/esplora.sock', electrs: '' };

/**
 * The server `env` chooses: rbitcoin, unless it
 * says electrs, which stands by as its fallback. Any other value throws, so a
 * misspelt name never runs a lane against the wrong server.
 */
export function esploraServer(env: NodeJS.ProcessEnv = process.env): EsploraServer {
  const chosen = env[ESPLORA_SERVER_ENV] || 'rbitcoin';
  const known = ESPLORA_SERVERS.find((server) => server === chosen);
  if (!known) throw new Error(`${ESPLORA_SERVER_ENV}=${chosen} is no Esplora server of the stack, use ${ESPLORA_SERVERS.join(' or ')}`);
  return known;
}

/** The slot number of the stack, as the allocator exports it. */
export const SLOT_ENV = 'E2E_SLOT';
/** The compose project / container name prefix of the stack. */
export const PREFIX_ENV = 'E2E_PREFIX';

/**
 * The highest slot count the port layout supports: the largest `n` for which
 * slots `0..n-1` never give two services the same port. Two bases collide only
 * when they are congruent modulo the stride, at `|a - b| / stride` slots apart;
 * 4200 (app) and 4500 (harness) are the closest such pair, so 30.
 */
export const MAX_SLOTS_SUPPORTED = (() => {
  const bases = Object.values(SLOT_PORT_BASES);
  let limit = Math.floor((65_535 - Math.max(...bases)) / SLOT_PORT_STRIDE) + 1;
  for (let i = 0; i < bases.length; i++) {
    for (let j = i + 1; j < bases.length; j++) {
      const d = Math.abs(bases[i] - bases[j]);
      if (d % SLOT_PORT_STRIDE === 0) limit = Math.min(limit, d / SLOT_PORT_STRIDE);
    }
  }
  return limit;
})();

/** Throws unless `slot` is a slot number the layout supports. */
export function assertSlotNumber(slot: number): void {
  if (!Number.isInteger(slot) || slot < 0 || slot >= MAX_SLOTS_SUPPORTED) {
    throw new Error(`slot ${slot} is outside 0..${MAX_SLOTS_SUPPORTED - 1}, the slots the port layout supports`);
  }
}

/** Every host port of slot `slot`. */
export function slotPorts(slot: number): Record<StackService, number> {
  assertSlotNumber(slot);
  const out = {} as Record<StackService, number>;
  for (const [service, base] of Object.entries(SLOT_PORT_BASES) as [StackService, number][]) {
    out[service] = base + slot * SLOT_PORT_STRIDE;
  }
  return out;
}

/**
 * The compose project / container prefix of slot `slot`: `ordpool-e2e` for
 * slot 0, the compose files' default, so a runner (always slot 0) keeps the
 * container names its workflow already reads (`ordpool-e2e-bitcoind`,
 * `ordpool-e2e-consumer-bitcoind`); `ordpool-e2e-s<N>` for every other slot.
 */
export function slotPrefix(slot: number): string {
  assertSlotNumber(slot);
  return slot === 0 ? 'ordpool-e2e' : `ordpool-e2e-s${slot}`;
}

/** Which compose file the stack comes from: it decides the container names. */
export type StackKind = 'regtest' | 'consumer';

/**
 * The services a stack of `kind` publishes on the host, its compose services
 * plus what runs beside it (fees stub, harness, a consumer's app and backend).
 * The allocator probes these ports before it hands out a slot: a port the
 * stack never opens does not make the slot unusable.
 */
export function stackServices(kind: StackKind): StackService[] {
  const all = Object.keys(SLOT_PORT_BASES) as StackService[];
  const notPublished: StackService[] = kind === 'regtest'
    ? ['zmqRawBlock', 'zmqRawTx', 'mariadb', 'redis']
    : [];
  return all.filter((s) => !notPublished.includes(s));
}

/**
 * The container names of a stack: `docker-compose.regtest.yml` names them
 * `<prefix>-<service>`, `docker-compose.consumer-environment.yml`
 * `<prefix>-consumer-<service>`.
 */
export function stackContainers(prefix: string, kind: StackKind): {
  bitcoind: string; electrs: string; ord: string; ordStock: string; mariadb: string; redis: string;
} {
  const p = kind === 'consumer' ? `${prefix}-consumer` : prefix;
  return {
    bitcoind: `${p}-bitcoind`,
    electrs: `${p}-electrs`,
    ord: `${p}-cat21-ord`,
    ordStock: `${p}-ord-stock`,
    mariadb: `${p}-mariadb`,
    redis: `${p}-redis`,
  };
}

/** The compose projects a stack under `prefix` can create, one per compose file. */
export function stackProjects(prefix: string): string[] {
  return [`${prefix}-regtest`, `${prefix}-consumer`];
}

/**
 * The environment of a stack in slot `slot`: `E2E_SLOT`, `E2E_PREFIX`, one
 * variable per host port, and the container names the regtest helpers
 * `docker exec` into (`REGTEST_BITCOIND_CONTAINER` and its siblings), and the
 * chosen Esplora server with its port and socket.
 */
export function slotEnv(slot: number, kind: StackKind = 'regtest', server: EsploraServer = 'rbitcoin'): Record<string, string> {
  const ports = slotPorts(slot);
  const prefix = slotPrefix(slot);
  const containers = stackContainers(prefix, kind);
  const env: Record<string, string> = {
    [SLOT_ENV]: String(slot),
    [PREFIX_ENV]: prefix,
    REGTEST_BITCOIND_CONTAINER: containers.bitcoind,
    REGTEST_ORD_CONTAINER: containers.ord,
    REGTEST_ORD_STOCK_CONTAINER: containers.ordStock,
  };
  for (const service of Object.keys(ports) as StackService[]) {
    env[SLOT_PORT_ENV[service]] = String(ports[service]);
  }
  env[ESPLORA_SERVER_ENV] = server;
  env[ESPLORA_PORT_ENV] = String(ports[server]);
  env[ESPLORA_SOCKET_ENV] = ESPLORA_SOCKET[server];
  return env;
}

/**
 * The error of a process that was not told which stack to use. There is no
 * default: another session's stack answers on every port and under every
 * name one could be guessed from, and would be written to.
 */
export function unnamedStack(missing: readonly string[]): Error {
  return new Error(
    `No regtest stack named: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set. `
    + 'Start your own and take its names from it: `node scripts/e2e-slots.mjs run -- <command>` '
    + '(in an app: `node node_modules/ordpool-sdk/scripts/e2e-slots.mjs run -- <command>`).',
  );
}

/** The host port of `service` as `env` sets it. Unset throws (`unnamedStack`), and so does a value that is no TCP port. */
export function stackPort(service: StackService, env: NodeJS.ProcessEnv = process.env): number {
  return portFrom(SLOT_PORT_ENV[service], env);
}

function portFrom(name: string, env: NodeJS.ProcessEnv): number {
  const raw = env[name];
  if (raw === undefined || raw === '') throw unnamedStack([name]);
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`${name}=${raw} is not a TCP port`);
  }
  return port;
}

/** The container names the helpers `docker exec` into. */
const CONTAINER_ENV = { bitcoind: 'REGTEST_BITCOIND_CONTAINER', ord: 'REGTEST_ORD_CONTAINER', ordStock: 'REGTEST_ORD_STOCK_CONTAINER' } as const;
/** The chain services with the variable that names their whole URL, for one that is not on localhost. */
export const CHAIN_URL_ENV = { esplora: 'REGTEST_ESPLORA_URL', ord: 'REGTEST_ORD_URL', ordStock: 'REGTEST_ORD_STOCK_URL' } as const;

/** Where each of them finds its host port. */
const CHAIN_PORT_ENV = { esplora: ESPLORA_PORT_ENV, ord: SLOT_PORT_ENV.ord, ordStock: SLOT_PORT_ENV.ordStock } as const;

/** The three containers and the three URLs that make up one chain. */
export interface ChainStack {
  containers: Record<keyof typeof CONTAINER_ENV, string>;
  urls: Record<keyof typeof CHAIN_URL_ENV, string>;
}

/**
 * The chain of the stack `env` names, all six parts of it or none: with one
 * missing, a coin created in one stack would be looked up in another. Every
 * helper reads its container or URL here, before it starts a process or opens
 * a connection.
 */
export function chainStack(env: NodeJS.ProcessEnv = process.env): ChainStack {
  const chain = Object.entries(CHAIN_URL_ENV) as Array<[keyof typeof CHAIN_URL_ENV, string]>;
  const missing = [
    ...Object.values(CONTAINER_ENV).filter((name) => !env[name]),
    ...chain.filter(([service, url]) => !env[url] && !env[CHAIN_PORT_ENV[service]]).map(([service, url]) => `${CHAIN_PORT_ENV[service]} (or ${url})`),
  ];
  if (missing.length > 0) throw unnamedStack(missing);
  const urls = Object.fromEntries(chain.map(([service, url]) => [service, env[url] || localUrl(CHAIN_PORT_ENV[service], env)]));
  const containers = Object.fromEntries(Object.entries(CONTAINER_ENV).map(([service, name]) => [service, env[name]]));
  return { containers, urls } as ChainStack;
}

/** Base URL of the stack's Esplora server, whichever one it chose. Like every chain service it needs the whole chain named (`chainStack`). */
export function esploraUrl(env: NodeJS.ProcessEnv = process.env): string {
  return chainStack(env).urls.esplora;
}

/** `http://localhost:<port>` of `service`, from `env`. */
export function stackUrl(service: StackService, env: NodeJS.ProcessEnv = process.env): string {
  return localUrl(SLOT_PORT_ENV[service], env);
}

function localUrl(portName: string, env: NodeJS.ProcessEnv): string {
  return `http://localhost:${portFrom(portName, env)}`;
}

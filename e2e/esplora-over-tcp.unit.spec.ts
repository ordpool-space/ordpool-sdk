/**
 * @jest-environment node
 * @test-kind unit
 * Real: the script of the rbitcoin container, run by this machine's Perl; TCP and unix sockets.
 * Faked: rbitcoin, by a Node process that listens on the socket and answers what the case needs.
 * Proves: bytes pass unchanged in both directions, an end or a break of one side reaches the other,
 *         nothing answers without the socket, and the container ends with the node.
 */
import { afterEach, describe, expect, it } from '@jest/globals';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(__dirname, 'rbitcoin-image/esplora-over-tcp.pl');
/** A server on the socket. `END`: answer once the caller has ended its side. `CUT`: break off after a part. `HOLD`: wait, and say when the caller is gone. */
const SERVER = `
const [path] = process.argv.slice(1);
try { require('fs').unlinkSync(path); } catch {}
const server = require('net').createServer({ allowHalfOpen: true }, (c) => {
  const got = [];
  let started = false;
  c.on('error', () => {});
  c.on('close', () => console.log('closed'));
  c.on('data', (d) => {
    got.push(d);
    if (started) return;
    started = true;
    if (d.subarray(0, 3).toString() === 'CUT') { c.write('part'); setImmediate(() => c.destroy()); }
    if (d.subarray(0, 4).toString() === 'HOLD') c.write('held');
  });
  c.on('end', () => c.end(Buffer.concat(got)));
}).listen(path, () => console.log('listening'));
process.on('SIGTERM', () => { console.log('term'); setTimeout(() => { console.log('saved'); process.exit(7); }, 300); });
`;

const started: Array<{ child: ChildProcess; dir: string }> = [];
afterEach(async () => {
  for (const { child, dir } of started.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await once(child, 'exit'); }
    rmSync(dir, { recursive: true });
  }
});

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, 'close');
  return port;
}

/** Runs the script with a fork that returns to the parent only after a new child had time to end. */
const LATE_PARENT = ['-e', 'BEGIN { *CORE::GLOBAL::fork = sub { my $pid = CORE::fork(); select(undef, undef, undef, 0.5) if $pid; $pid } } do shift or die $@'];

async function start(program: string[], waitFor: string, leaveBehind = false, perlArguments: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'eot-'));
  const path = join(dir, 's');
  if (leaveBehind) writeFileSync(path, '');
  const port = await freePort();
  const child = spawn('perl', [...perlArguments, SCRIPT, path, ...program.map((part) => (part === 'SOCKET' ? path : part))], { env: { ...process.env, ESPLORA_TCP_PORT: String(port) } });
  started.push({ child, dir });
  let output = '';
  const said = (text: string) => new Promise<void>((resolve, reject) => {
    const look = () => { if (output.includes(text)) resolve(); };
    child.stdout.on('data', look);
    child.stderr.on('data', look);
    child.once('exit', () => (output.includes(text) ? resolve() : reject(new Error(`ended without "${text}": ${output}`))));
    look();
  });
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  await said(waitFor);
  return { child, path, port, said, output: () => output };
}
const withServer = (leaveBehind = false) => start([process.execPath, '-e', SERVER, 'SOCKET'], 'listening', leaveBehind);

/** Everything the other side sends until it ends or breaks off. */
async function read(socket: Socket): Promise<Buffer> {
  const got: Buffer[] = [];
  socket.on('data', (d) => got.push(d));
  socket.on('error', () => undefined);
  await once(socket, 'close');
  return Buffer.concat(got);
}

describe('the TCP port in front of the Esplora socket', () => {
  it('carries bytes unchanged both ways, and an ended direction as an ended direction', async () => {
    const { port } = await withServer();
    const sent = Buffer.alloc(3_000_000, 0).map((_, i) => (i * 7 + (i >> 8)) % 256);
    const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
    const answer = read(socket);
    socket.end(sent);
    const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    expect([(await answer).length, sha(await answer)]).toEqual([sent.length, sha(sent)]);
  });

  it('serves connections beside forty that hang', async () => {
    const { port } = await withServer();
    const waiting = Array.from({ length: 40 }, () => connect({ port, host: '127.0.0.1' }));
    await Promise.all(waiting.map((socket) => { socket.write('HOLD'); return once(socket, 'data'); }));
    const answers = Array.from({ length: 20 }, (_, i) => {
      const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
      const answer = read(socket);
      socket.end(`call ${i}`);
      return answer.then(String);
    });
    expect(await Promise.all(answers)).toEqual(Array.from({ length: 20 }, (_, i) => `call ${i}`));
    expect(waiting.map((socket) => socket.readyState)).toEqual(waiting.map(() => 'open'));
    waiting.forEach((socket) => socket.destroy());
  });

  it('an answer that breaks off closes the connection after the part that came', async () => {
    const { port } = await withServer();
    const socket = connect({ port, host: '127.0.0.1' });
    const answer = read(socket);
    socket.write('CUT');
    expect(String(await answer)).toBe('part');
  });

  it('a caller that breaks off closes the connection to the node', async () => {
    const { port, said } = await withServer();
    const socket = connect({ port, host: '127.0.0.1' });
    socket.write('HOLD');
    await once(socket, 'data');
    socket.resetAndDestroy();
    await said('closed');
  });

  it('without a socket the connection is closed unanswered, and the reason is in the output', async () => {
    const { port, path, said } = await start([process.execPath, '-e', "console.log('up'); setInterval(() => {}, 1000)"], 'up');
    const socket = connect({ port, host: '127.0.0.1' });
    expect(await read(socket)).toHaveLength(0);
    await said(`cannot reach ${path}`);
  });

  it('a socket file left behind does not stand in the way', async () => {
    const { port, path } = await withServer(true);
    expect(existsSync(path)).toBe(true);
    const socket = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
    const answer = read(socket);
    socket.end('hello');
    expect(String(await answer)).toBe('hello');
  });

  it('a stop reaches the node and waits for it, and its status is the status of the container', async () => {
    const { child, output } = await withServer();
    child.kill('SIGTERM');
    const [code] = await once(child, 'exit');
    expect([code, output()]).toEqual([7, expect.stringMatching(/term\n[^]*saved/)]);
  });

  it('a port that is taken ends it with an error before the node starts', async () => {
    const { port } = await withServer();
    const second = spawn('perl', [SCRIPT, '/no/socket', process.execPath, '-e', "console.log('started')"], { env: { ...process.env, ESPLORA_TCP_PORT: String(port) } });
    let output = '';
    second.stdout.on('data', (d) => { output += d; });
    second.stderr.on('data', (d) => { output += d; });
    const [code] = await once(second, 'close');
    expect([code === 0, output]).toEqual([false, expect.stringMatching(/^esplora-over-tcp: cannot listen on port/)]);
  });

  it.each([['ends by itself', [process.execPath, '-e', 'process.exit(3)'], 3], ['cannot be started', ['/no/such/node'], 127]])('a node that %s ends the container', async (_, program, status) => {
    const { child } = await start(program as string[], 'ended with status');
    if (child.exitCode === null) await once(child, 'exit');
    expect(child.exitCode).toBe(status);
  });

  it('a node that ends before the script watches it ends the container', async () => {
    const { child } = await start(['/no/such/node'], 'ended with status', false, LATE_PARENT);
    if (child.exitCode === null) await once(child, 'exit');
    expect(child.exitCode).toBe(127);
  });
});

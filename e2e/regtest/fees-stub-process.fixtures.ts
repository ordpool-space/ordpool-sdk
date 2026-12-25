import { ChildProcess, spawn } from 'node:child_process';
import { Server } from 'node:http';
import { AddressInfo } from 'node:net';
import * as path from 'node:path';

export const FEES_STUB = path.resolve(__dirname, 'fees-esplora-stub.mjs');

/** An address nothing answers at: port 9 (discard) of this machine. */
export const UNREACHABLE_URL = 'http://127.0.0.1:9';

/**
 * Starts the fees stub on a port the system picks as it binds, read from the
 * line the stub prints, so no other process can take the port before it. It
 * binds 127.0.0.1 like every other server of these tests: beside a stub on all
 * addresses, macOS gives the same port on 127.0.0.1 to a second server, which
 * then gets the stub's requests.
 * Rejects with the stub's own words when it ends instead of listening.
 */
export function startFeesStub(env: Record<string, string> = {}): Promise<{ stub: ChildProcess; base: string }> {
  const stub = spawn(process.execPath, [FEES_STUB], {
    env: { ...process.env, PORT: '0', HOST: '127.0.0.1', ESPLORA_URL: UNREACHABLE_URL, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  return new Promise((resolve, reject) => {
    stub.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      const port = /listening on :(\d+) /.exec(out)?.[1];
      if (port) resolve({ stub, base: `http://127.0.0.1:${port}` });
    });
    stub.stderr?.on('data', (chunk: Buffer) => { err += chunk.toString(); });
    stub.once('error', reject);
    // `close` comes after the last output, so the reason is complete.
    stub.once('close', (code, signal) => reject(new Error(`stub ended with ${code ?? signal}: ${err.trim()}`)));
  });
}

/** Lets a server listen on a port the system picks, and gives its address. */
export async function listenLocally(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/**
 * @test-kind unit
 * Real:   e2e/esplora-tip.sh's wait_for_esplora_tip and tell_esplora_server, run by bash with the real curl
 * Faked:  the Esplora server, a loopback HTTP server answering /blocks/tip/height,
 *         /block/<hash>/txids and the status of an unknown block in the order ordpool-electrs serves them (header
 *         first, then the block's transactions)
 * Proves: the wait returns 0 only once the block's txids answer 200, not when
 *         the height alone stands; the server that answers is named, and one that is not
 *         the chosen one ends the bootstrap; a timeout returns 1 and names what was missing
 */
import { spawn } from 'node:child_process';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';

const SCRIPT = path.resolve(__dirname, 'esplora-tip.sh');
const HASH = 'cd'.repeat(32);
const UNKNOWN_BLOCK = `/block/${'11'.repeat(32)}/status`;

/** A server at `height`, answering 404 on the block's txids for the first `txids404` asks, and `unknownStatus` for an unknown block. */
async function fakeEsplora(height: number, txids404: number, unknownStatus = 404): Promise<{ url: string; asked: string[]; close(): void }> {
  const asked: string[] = [];
  let txidAsks = 0;
  const server = http.createServer((req, res) => {
    asked.push(req.url ?? '');
    if (req.url === '/blocks/tip/height') {
      res.end(String(height));
    } else if (req.url === `/block/${HASH}/txids`) {
      txidAsks += 1;
      res.statusCode = txidAsks <= txids404 ? 404 : 200;
      res.end(txidAsks <= txids404 ? 'Block not found' : '[]');
    } else if (req.url === UNKNOWN_BLOCK) {
      res.statusCode = unknownStatus;
      res.end();
    } else {
      res.statusCode = 500;
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, asked, close: () => server.close() };
}

/** Sources the script and calls the wait, as the bootstrap scripts do under `set -euo pipefail`. */
function waitFor(url: string, height: number, attempts: number, server?: string): Promise<{ status: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(
      'bash',
      ['-c', `set -euo pipefail; . "${SCRIPT}"; wait_for_esplora_tip "$1" "$2" "$3"`, 'bash', url, String(height), HASH],
      { env: { ...process.env, ESPLORA_TIP_WAIT_ATTEMPTS: String(attempts), ESPLORA_SERVER: server } },
    );
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
    child.on('close', (status) => resolve({ status, stderr }));
  });
}

describe('wait_for_esplora_tip', () => {
  it('height reached but the block not written yet: polls again until its txids answer', async () => {
    const esplora = await fakeEsplora(105, 1);
    try {
      const r = await waitFor(esplora.url, 105, 5);
      expect([r.status, r.stderr, esplora.asked]).toEqual([
        0, `Esplora server: rbitcoin at ${esplora.url}\n`,
        ['/blocks/tip/height', `/block/${HASH}/txids`, '/blocks/tip/height', `/block/${HASH}/txids`, UNKNOWN_BLOCK],
      ]);
    } finally {
      esplora.close();
    }
  });

  it('a timeout while the block answers 404 returns 1 and says so', async () => {
    const esplora = await fakeEsplora(105, Number.POSITIVE_INFINITY);
    try {
      const r = await waitFor(esplora.url, 105, 1);
      expect([r.status, r.stderr.trim()]).toEqual([
        1, `the Esplora server didn't serve block 105 (${HASH}) after 1 polls; last: GET /block/${HASH}/txids -> HTTP 404`,
      ]);
    } finally {
      esplora.close();
    }
  });

  it('a timeout below the height returns 1 without asking for the block', async () => {
    const esplora = await fakeEsplora(104, 0);
    try {
      const r = await waitFor(esplora.url, 105, 1);
      expect([r.status, r.stderr.trim(), esplora.asked]).toEqual([
        1, `the Esplora server didn't serve block 105 (${HASH}) after 1 polls; last: tip height 104`, ['/blocks/tip/height'],
      ]);
    } finally {
      esplora.close();
    }
  });

  it.each([
    ['electrs', 200, 0, (url: string) => `Esplora server: electrs at ${url}`],
    ['electrs', 404, 1, (url: string) => `${url} is not electrs: the status of an unknown block answers 404, electrs answers 200`],
    ['rbitcoin', 200, 1, (url: string) => `${url} is not rbitcoin: the status of an unknown block answers 200, rbitcoin answers 404`],
    ['mempool', 404, 1, () => 'ESPLORA_SERVER=mempool is no Esplora server of the stack, use rbitcoin or electrs'],
  ])('%s chosen, an unknown block answers %i: status %i, and the log says why', async (server, unknownStatus, status, said) => {
    const esplora = await fakeEsplora(105, 0, unknownStatus);
    try {
      const r = await waitFor(esplora.url, 105, 1, server);
      expect([r.status, r.stderr.trim()]).toEqual([status, said(esplora.url)]);
    } finally {
      esplora.close();
    }
  });
});

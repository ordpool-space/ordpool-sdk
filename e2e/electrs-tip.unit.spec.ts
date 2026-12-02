/**
 * @test-kind unit
 * Real:   e2e/electrs-tip.sh's wait_for_electrs_tip, run by bash with the real curl
 * Faked:  electrs, a loopback HTTP server answering /blocks/tip/height and
 *         /block/<hash>/txids in the order ordpool-electrs serves them (header
 *         first, then the block's transactions)
 * Proves: the wait returns 0 only once the block's txids answer 200, not when
 *         the height alone stands; a timeout returns 1 and names what was missing
 */
import { spawn } from 'node:child_process';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';

const SCRIPT = path.resolve(__dirname, 'electrs-tip.sh');
const HASH = 'cd'.repeat(32);

/** electrs at `height`, answering 404 on the block's txids for the first `txids404` asks. */
async function fakeElectrs(height: number, txids404: number): Promise<{ url: string; asked: string[]; close(): void }> {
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
function waitFor(url: string, height: number, attempts: number): Promise<{ status: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(
      'bash',
      ['-c', `set -euo pipefail; . "${SCRIPT}"; wait_for_electrs_tip "$1" "$2" "$3"`, 'bash', url, String(height), HASH],
      { env: { ...process.env, ELECTRS_TIP_WAIT_ATTEMPTS: String(attempts) } },
    );
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
    child.on('close', (status) => resolve({ status, stderr }));
  });
}

describe('wait_for_electrs_tip', () => {
  it('height reached but the block not written yet: polls again until its txids answer', async () => {
    const electrs = await fakeElectrs(105, 1);
    try {
      const r = await waitFor(electrs.url, 105, 5);
      expect([r.status, r.stderr, electrs.asked]).toEqual([
        0, '',
        ['/blocks/tip/height', `/block/${HASH}/txids`, '/blocks/tip/height', `/block/${HASH}/txids`],
      ]);
    } finally {
      electrs.close();
    }
  });

  it('a timeout while the block answers 404 returns 1 and says so', async () => {
    const electrs = await fakeElectrs(105, Number.POSITIVE_INFINITY);
    try {
      const r = await waitFor(electrs.url, 105, 1);
      expect([r.status, r.stderr.trim()]).toEqual([
        1, `electrs didn't serve block 105 (${HASH}) after 1 polls; last: GET /block/${HASH}/txids -> HTTP 404`,
      ]);
    } finally {
      electrs.close();
    }
  });

  it('a timeout below the height returns 1 without asking for the block', async () => {
    const electrs = await fakeElectrs(104, 0);
    try {
      const r = await waitFor(electrs.url, 105, 1);
      expect([r.status, r.stderr.trim(), electrs.asked]).toEqual([
        1, `electrs didn't serve block 105 (${HASH}) after 1 polls; last: tip height 104`, ['/blocks/tip/height'],
      ]);
    } finally {
      electrs.close();
    }
  });
});

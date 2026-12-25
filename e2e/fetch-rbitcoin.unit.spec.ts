/**
 * @test-kind unit
 * Real:   e2e/fetch-rbitcoin.sh run by bash, curl, tar and openssl
 * Faked:  the release page: archives made here, read from a file:// address; the pins, in a copy of build-pins.env
 * Proves: only an archive and a program with the pinned checksums are handed on, and an archive with another one is
 *         never unpacked
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const SHA = 'ab'.repeat(20);
const TAG = `test-build-${SHA.slice(0, 12)}`;
const ARCH = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
const NAME = `rbitcoin-${TAG}-${ARCH}-linux-musl`;
const sha256 = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** The script beside its own pins, and a release holding one archive; `pins` replaces what the pins say. */
function run(pins: { archive?: string; node?: string } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-rbitcoin-'));
  const [scripts, release, tmp] = ['scripts', `releases/${TAG}`, 'tmp'].map((d) => path.join(dir, d));
  for (const d of [scripts, tmp, path.join(release, NAME)]) fs.mkdirSync(d, { recursive: true });
  const program = path.join(release, NAME, 'rbitcoin-node');
  fs.writeFileSync(program, 'the program', { mode: 0o755 });
  fs.writeFileSync(path.join(release, NAME, 'README.txt'), 'not needed');
  const archive = path.join(release, `${NAME}.tar.gz`);
  execFileSync('tar', ['-czf', archive, '-C', release, NAME]);

  for (const f of ['fetch-rbitcoin.sh', 'build-pins.sh']) fs.copyFileSync(path.join(__dirname, f), path.join(scripts, f));
  const [archiveSha, nodeSha] = [pins.archive ?? sha256(archive), pins.node ?? sha256(program)];
  fs.writeFileSync(path.join(scripts, 'build-pins.env'), [
    `RBITCOIN_SHA=${SHA}`,
    ...['X86_64', 'AARCH64'].flatMap((a) => [`RBITCOIN_${a}_ARCHIVE_SHA256=${archiveSha}`, `RBITCOIN_${a}_NODE_SHA256=${nodeSha}`]),
  ].join('\n'));
  const r = spawnSync('bash', [path.join(scripts, 'fetch-rbitcoin.sh')], {
    env: { PATH: process.env.PATH, TMPDIR: tmp, RBITCOIN_RELEASES: `file://${dir}/releases` }, encoding: 'utf8',
  });
  return { status: r.status, stdout: r.stdout.trim(), stderr: r.stderr, left: fs.readdirSync(tmp) };
}

describe('fetch-rbitcoin.sh', () => {
  it('prints a new directory that holds the program and nothing else', () => {
    const r = run();
    expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: '' });
    expect(fs.readdirSync(r.stdout)).toEqual(['rbitcoin-node']);
    expect(fs.readFileSync(path.join(r.stdout, 'rbitcoin-node'), 'utf8')).toBe('the program');
  });

  it.each([
    ['archive', `${NAME}.tar.gz has sha256`],
    ['node', `rbitcoin-node of ${NAME} has sha256`],
  ])('another checksum of the %s: an error naming both, no directory, nothing left behind', (which, said) => {
    const r = run({ [which]: 'f'.repeat(64) });
    expect({ status: r.status, stdout: r.stdout, left: r.left }).toEqual({ status: 1, stdout: '', left: [] });
    expect(r.stderr).toContain(said);
    expect(r.stderr).toContain(`build-pins.env pins ${'f'.repeat(64)}`);
  });

  it('compares the archive before it unpacks it', () => {
    const script = fs.readFileSync(path.join(__dirname, 'fetch-rbitcoin.sh'), 'utf8');
    const at = (line: RegExp) => script.search(line);
    expect(at(/^curl /m)).toBeGreaterThan(0);
    expect(at(/^compare "\$work\/archive\.tar\.gz"/m)).toBeGreaterThan(at(/^curl /m));
    expect(at(/^tar /m)).toBeGreaterThan(at(/^compare "\$work\/archive\.tar\.gz"/m));
  });
});

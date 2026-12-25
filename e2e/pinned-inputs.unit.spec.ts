/**
 * @test-kind unit
 * Real:   package-lock.json, the workflow files, e2e/playwright/playwright-bootstrap.sh run by bash with unzip,
 *         openssl and node
 * Faked:  `gh`, which copies a file made here instead of downloading a release asset; the pinned sha256 in a copy
 *         of the script
 * Proves: every package of the registry is locked with its checksum, every workflow only reads the repository and
 *         leaves no token behind, and a wallet file is unpacked only when it is the pinned one
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

describe('package-lock.json', () => {
  it('every package comes from the npm registry with its sha512, except our parser, which a commit pins', () => {
    const { packages } = JSON.parse(read('package-lock.json')) as { packages: Record<string, { resolved?: string; integrity?: string }> };
    const others = Object.entries(packages).filter(([where, p]) => where !== ''
      && !(p.resolved?.startsWith('https://registry.npmjs.org/') && /^sha512-[A-Za-z0-9+/]{86}==$/.test(p.integrity ?? '')));
    expect(Object.keys(packages).length).toBeGreaterThan(1);
    expect(others.map(([where, p]) => [where, p.resolved?.replace(/#[0-9a-f]{40}$/, '#<commit>')]))
      .toEqual([['node_modules/ordpool-parser', 'git+ssh://git@github.com/ordpool-space/ordpool-parser.git#<commit>']]);
  });

  it('the workflows install exactly what it says', () => {
    const dir = path.join(ROOT, '.github/workflows');
    const installs = fs.readdirSync(dir).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').match(/^ *(?:- )?run: npm (?:ci|i|install)\b.*$/gm) ?? []);
    expect(installs.length).toBeGreaterThan(0);
    expect(installs.filter((line) => !/npm ci$/.test(line))).toEqual([]);
  });
});

describe('the workflows', () => {
  const files = fs.readdirSync(path.join(ROOT, '.github/workflows'));

  it.each(files)('%s reads the repository, nothing more, and no checkout leaves its token behind', (file) => {
    const text = read(`.github/workflows/${file}`);
    expect(text.match(/^permissions:\n(?: +.*\n)+/m)?.[0].replace(/ +#.*/g, '')).toBe('permissions:\n  contents: read\n');
    expect(text.match(/^ +permissions:/m)).toBeNull();
    const checkouts = text.split(/^(?= *- )/m).filter((step) => /uses: actions\/checkout@/.test(step));
    expect(checkouts.length).toBeGreaterThan(0);
    expect(checkouts.filter((step) => !/^ +persist-credentials: false$/m.test(step))).toEqual([]);
  });
});

describe('playwright-bootstrap.sh', () => {
  const SCRIPT = 'e2e/playwright/playwright-bootstrap.sh';
  const text = read(SCRIPT);
  const VERSION = /\n {2}alby\)\n {4}VERSION="([^"]+)"/.exec(text)![1];

  /** A folder holding a copy of the script that pins the file with `pinned` in it, and a `gh` that hands out `served`. */
  function staged({ pinned = 'the wallet', served = pinned, version = VERSION }: { pinned?: string; served?: string; version?: string } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pinned-inputs-'));
    const crx = (content: string) => {
      const src = fs.mkdtempSync(path.join(dir, 'crx-'));
      fs.writeFileSync(path.join(src, 'manifest.json'), JSON.stringify({ version }));
      fs.writeFileSync(path.join(src, 'content.js'), content);
      execFileSync('zip', ['-q', '-X', 'a.zip', 'manifest.json', 'content.js'], { cwd: src });
      return Buffer.concat([Buffer.from('Cr24'), fs.readFileSync(path.join(src, 'a.zip'))]);
    };
    const good = crx(pinned);
    fs.writeFileSync(path.join(dir, 'served.crx'), served === pinned ? good : crx(served));
    const sha256 = createHash('sha256').update(good).digest('hex');
    const script = path.join(dir, SCRIPT);
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, text.replace(/(\n {2}alby\)\n(?: {4}.*\n)*? {4}ASSET_SHA256=")[^"]*/, `$1${sha256}`));
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'bin/gh'), `#!/bin/bash\necho asked >> "${dir}/asked"\nwhile [ "$1" != --output ]; do shift; done\ncp "${dir}/served.crx" "$2"\n`, { mode: 0o755 });
    const extension = path.join(dir, 'e2e/extensions/alby');
    return {
      extension,
      run: () => {
        const r = spawnSync('bash', [script, 'alby'], { env: { PATH: `${dir}/bin:${process.env.PATH}`, GH_TOKEN: 'none' }, encoding: 'utf8' });
        const content = path.join(extension, 'content.js');
        return {
          status: r.status, stderr: r.stderr,
          unpacked: fs.existsSync(content) ? fs.readFileSync(content, 'utf8') : null,
          downloads: fs.existsSync(`${dir}/asked`) ? fs.readFileSync(`${dir}/asked`, 'utf8').trim().split('\n').length : 0,
        };
      },
    };
  }

  it('every downloaded wallet has a pinned sha256', () => {
    const blocks = [...text.matchAll(/^ {2}([a-z0-9]+)\)\n((?: {4}.*\n)+?) {4};;/gm)].filter(([, , body]) => /ASSET_NAME="[^"]+"/.test(body));
    expect(blocks.map(([, wallet]) => wallet)).toEqual(['xverse', 'unisat', 'leather', 'okx', 'phantom', 'wizz', 'alby']);
    const pins = blocks.map(([, , body]) => /ASSET_SHA256="([0-9a-f]{64})"/.exec(body)?.[1]);
    expect(pins).not.toContain(undefined);
    expect(new Set(pins).size).toBe(blocks.length);
  });

  it('the pinned file is unpacked once, and a second call keeps it', () => {
    const wallet = staged();
    expect(wallet.run()).toMatchObject({ status: 0, unpacked: 'the wallet', downloads: 1 });
    expect(wallet.run()).toMatchObject({ status: 0, unpacked: 'the wallet', downloads: 1 });
  });

  it('another file of the same version is an error naming both checksums, and is not unpacked', () => {
    const r = staged({ served: 'another wallet' }).run();
    expect(r).toMatchObject({ status: 1, unpacked: null });
    expect(r.stderr).toMatch(/^ERROR: alby-bitcoin-wallet-v\S+\.crx has sha256 [0-9a-f]{64}, this script pins [0-9a-f]{64}$/m);
  });

  it('an unpacked copy of the same version that did not come from the pinned file is replaced', () => {
    const wallet = staged();
    fs.mkdirSync(wallet.extension, { recursive: true });
    fs.writeFileSync(path.join(wallet.extension, 'manifest.json'), JSON.stringify({ version: VERSION }));
    fs.writeFileSync(path.join(wallet.extension, 'content.js'), 'of unknown origin');
    expect(wallet.run()).toMatchObject({ status: 0, unpacked: 'the wallet', downloads: 1 });
  });

  it('a pinned file whose manifest names another version is an error, and nothing stays unpacked', () => {
    const r = staged({ version: '9.9.9' }).run();
    expect(r).toMatchObject({ status: 1, unpacked: null });
    expect(r.stderr).toContain(`ERROR: manifest version (9.9.9) differs from pinned (${VERSION})`);
  });
});

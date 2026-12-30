/**
 * @test-kind unit
 * Real:   package-lock.json, the workflow files, e2e/load-shared-base.sh and e2e/playwright/playwright-bootstrap.sh run by bash with unzip,
 *         openssl, node and signed-crx.mjs
 * Faked:  `docker`, which writes down what it is asked; `gh`, which copies a file made here instead of downloading a release asset; the extension, signed with keys
 *         made here; its sha256 and its id in a copy of the script
 * Proves: every package of the registry is locked with its checksum, every workflow only reads the repository and
 *         leaves no token behind, the program that builds the images is pinned by its digest, and a wallet file is unpacked only when it is the pinned one and signed by the key of
 *         its extension, into a folder that holds nobody else's files; a job that starts the stack without building has built
 *         every image it starts, after loading the image they share
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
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

  it('build images with a BuildKit pinned by its digest, the same one everywhere', () => {
    const builders = files.flatMap((file) => read(`.github/workflows/${file}`).split(/^(?= *- )/m))
      .filter((step) => /uses: docker\/setup-buildx-action@/.test(step))
      .map((step) => /^ +driver-opts: image=(.+)$/m.exec(step)?.[1]);
    expect(builders).toHaveLength(3);
    expect(builders[0]).toMatch(/^moby\/buildkit:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);
    expect(new Set(builders).size).toBe(1);
  });
});

describe('the images of the stack', () => {
  /** Every service that is built here, with its profiles. */
  const built = [...read('e2e/docker-compose.regtest.yml').matchAll(/^ {2}([a-z0-9-]+):\n((?: {4}.*\n|\s*\n| *#.*\n)+)/gm)]
    .filter(([, , body]) => /^ {4}build:/m.test(body))
    .map(([, name, body]) => ({ name, profiles: [.../^ {4}profiles:\n((?: {6}- .*\n)+)/m.exec(body)?.[1].matchAll(/- (\S+)/g) ?? []].map(([, p]) => p) }));
  const started = (command: string) => {
    const on = [...command.matchAll(/--profile (\S+)/g)].map(([, p]) => p);
    return built.filter(({ profiles }) => profiles.length === 0 || profiles.some((p) => on.includes(p))).map(({ name }) => name);
  };
  const jobs = fs.readdirSync(path.join(ROOT, '.github/workflows')).flatMap((file) =>
    read(`.github/workflows/${file}`).split(/^(?= {2}[a-z0-9-]+:$)/m).map((text) => ({
      job: `${file} ${/^ {2}([a-z0-9-]+):$/m.exec(text)?.[1]}`,
      commands: text.replace(/^ *#.*\n/gm, '').replace(/run: >\n((?: {10}.*\n)+)/g, (_, lines: string) => lines.trim().replace(/\n +/g, ' ') + '\n')
        .split('\n').filter((line) => /docker compose .*-f e2e\/docker-compose\.regtest\.yml/.test(line)),
    })).filter(({ commands }) => commands.some((c) => / up .*--no-build/.test(c))));

  it('are named as this test reads them', () => {
    expect(built.map(({ name }) => name)).toEqual(expect.arrayContaining(['rbitcoin', 'electrs', 'ord', 'ord-stock']));
    expect(jobs.map(({ job }) => job)).toEqual(['e2e-playwright.yml playwright', 'e2e-regtest.yml regtest', 'e2e-regtest.yml electrs']);
  });

  it.each(['regtest', 'consumer-environment'])('of docker-compose.%s.yml are built under a name of their own', (file) => {
    const names = read(`e2e/docker-compose.${file}.yml`).split(/^(?= {2}[a-z0-9-]+:$)/m)
      .filter((service) => /^ {4}build:/m.test(service)).map((service) => /^ {4}image: (.+)$/m.exec(service)?.[1]);
    expect(names.length).toBeGreaterThan(3);
    expect(names).not.toContain(undefined);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });

  it.each(jobs)('$job builds every image it starts', ({ commands }) => {
    const made = commands.flatMap((c) => {
      const named = / build((?: [a-z0-9-]+)*)$/.exec(c.trimEnd());
      return named === null ? [] : named[1] === '' ? started(c) : named[1].trim().split(' ');
    });
    const up = commands.filter((c) => / up /.test(c)).flatMap(started);
    expect(up).toContain('rbitcoin');
    expect(up.filter((name) => !made.includes(name))).toEqual([]);
  });

  it('are built only once the Debian image they share is loaded', () => {
    const LOADS = /load-shared-base\.sh/;
    const steps = fs.readdirSync(path.join(ROOT, '.github/workflows')).flatMap((file) => read(`.github/workflows/${file}`).replace(/^ *#.*\n/gm, '').split(/^(?= *- )/m))
      .filter((step) => /docker compose .*-f e2e\/docker-compose\.regtest\.yml.* build\b/.test(step));
    expect(steps).toHaveLength(3);
    const bootstrap = /if \[ "\$BUILDX_CACHE" = 1 \]; then\n([\s\S]*?)\n {2}else/.exec(read('e2e/consumer-environment-bootstrap.sh'))![1];
    for (const text of [...steps, bootstrap]) {
      const lines = text.split('\n');
      const loads = lines.findIndex((line) => LOADS.test(line));
      expect(loads).toBeGreaterThan(-1);
      expect(loads).toBeLessThan(lines.findIndex((line) => /(docker compose|COMPOSE\[@\]).* build\b/.test(line)));
    }
  });

  describe('load-shared-base.sh', () => {
    const COMPOSE = ['regtest', 'consumer-environment'].map((name) => `docker-compose.${name}.yml`);
    /** Runs a copy of the script beside compose files changed by `change`, with a `docker` that keeps its arguments and its input. */
    function load(change: (text: string) => string = (text) => text) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-shared-base-'));
      fs.copyFileSync(path.join(ROOT, 'e2e/load-shared-base.sh'), path.join(dir, 'load-shared-base.sh'));
      fs.writeFileSync(path.join(dir, COMPOSE[0]), read(`e2e/${COMPOSE[0]}`));
      fs.writeFileSync(path.join(dir, COMPOSE[1]), change(read(`e2e/${COMPOSE[1]}`)));
      fs.mkdirSync(path.join(dir, 'bin'));
      fs.writeFileSync(path.join(dir, 'bin/docker'), `#!/bin/bash\n{ echo "$@"; cat; } > "${dir}/asked"\n`, { mode: 0o755 });
      const r = spawnSync('bash', [path.join(dir, 'load-shared-base.sh')], { env: { PATH: `${dir}/bin:${process.env.PATH}` }, encoding: 'utf8' });
      const asked = fs.existsSync(`${dir}/asked`) ? fs.readFileSync(`${dir}/asked`, 'utf8') : null;
      fs.rmSync(dir, { recursive: true });
      return { status: r.status, stderr: r.stderr, asked };
    }

    it('loads the image both stacks name', () => {
      const [, base] = /^ *FROM (debian:\S+)$/m.exec(read(`e2e/${COMPOSE[0]}`))!;
      expect(load()).toEqual({ status: 0, stderr: '', asked: `buildx build --output type=cacheonly -\nFROM ${base}\nRUN true\n` });
    });

    it.each([
      ['two different ones', (text: string) => text.replace(/(FROM debian:\S+@sha256:)[0-9a-f]{64}/, `$1${'0'.repeat(64)}`)],
      ['one without a digest', (text: string) => text.replace(/(FROM debian:\S+)@sha256:[0-9a-f]{64}/g, '$1')],
    ])('ends with an error and loads nothing when the stacks name %s', (_, change) => {
      const r = load(change);
      expect(r).toMatchObject({ status: 1, asked: null });
      expect(r.stderr).toContain('load-shared-base: expected one Debian image pinned by digest');
    });
  });
});

describe('playwright-bootstrap.sh', () => {
  const FOLDER = 'e2e/playwright';
  const text = read(`${FOLDER}/playwright-bootstrap.sh`);
  const block = (wallet: string) => new RegExp(`(?<=\\n {2}${wallet}\\)\\n)(?: {4}.*\\n)+?(?= {4};;)`).exec(text)![0];
  const VERSION = /VERSION="([^"]+)"/.exec(block('alby'))![1];
  const ASSET = /ASSET_NAME="([^"]+)"/.exec(block('alby'))![1].replace('${VERSION}', VERSION);

  interface Key { kind: 2 | 3; secret: KeyObject; spki: Buffer }
  const keyOf = (kind: Key['kind'], pair: { privateKey: KeyObject; publicKey: KeyObject }): Key =>
    ({ kind, secret: pair.privateKey, spki: pair.publicKey.export({ type: 'spki', format: 'der' }) });
  const [OWN, STORE, STRANGER] = [
    keyOf(2, generateKeyPairSync('rsa', { modulusLength: 2048 })), keyOf(3, generateKeyPairSync('ec', { namedCurve: 'prime256v1' })),
    keyOf(2, generateKeyPairSync('rsa', { modulusLength: 2048 })),
  ];
  const idBytes = (key: Key) => createHash('sha256').update(key.spki).digest().subarray(0, 16);
  const OWN_ID = idBytes(OWN).toString('hex').replace(/./g, (digit) => 'abcdefghijklmnop'[parseInt(digit, 16)]);

  const uint32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const varint = (n: number): number[] => (n < 128 ? [n] : [(n % 128) + 128, ...varint(Math.floor(n / 128))]);
  /** One length-delimited protobuf field. */
  const field = (number: number, value: Buffer) => Buffer.concat([Buffer.from([...varint(number * 8 + 2), ...varint(value.length)]), value]);

  function zipOf(files: Record<string, string>): Buffer {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pinned-inputs-zip-'));
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
    execFileSync('zip', ['-q', '-X', 'a.zip', ...Object.keys(files)], { cwd: dir });
    const zip = fs.readFileSync(path.join(dir, 'a.zip'));
    fs.rmSync(dir, { recursive: true });
    return zip;
  }
  const extensionZip = (content = 'the wallet', version = VERSION) => zipOf({ 'manifest.json': JSON.stringify({ version }), 'content.js': content });

  interface Parts { archive?: Buffer; keys?: Key[]; signedHeader?: Buffer; unsigned?: Buffer; signedArchive?: Buffer }
  /** A CRX3 file laid out as in Chromium's crx3.proto, signed by `keys`. */
  function crxOf({ archive = extensionZip(), keys = [OWN, STORE], signedHeader = field(1, idBytes(OWN)), unsigned = Buffer.alloc(0), signedArchive = archive }: Parts = {}): Buffer {
    const covered = Buffer.concat([Buffer.from('CRX3 SignedData\0'), uint32(signedHeader.length), signedHeader, signedArchive]);
    const proofs = keys.map((key) => field(key.kind, Buffer.concat([field(1, key.spki), field(2, sign('sha256', covered, key.secret))])));
    const header = Buffer.concat([...proofs, unsigned, field(10000, signedHeader)]);
    return Buffer.concat([Buffer.from('Cr24'), uint32(3), uint32(header.length), header, archive]);
  }

  const made: string[] = [];
  afterAll(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

  /** A folder holding a copy of the script that pins `crx`, and a `gh` that hands out `served`. */
  function staged(crx: Buffer = crxOf(), served: Buffer = crx) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pinned-inputs-'));
    made.push(dir);
    fs.writeFileSync(path.join(dir, 'served.crx'), served);
    fs.mkdirSync(path.join(dir, FOLDER), { recursive: true });
    fs.copyFileSync(path.join(ROOT, FOLDER, 'signed-crx.mjs'), path.join(dir, FOLDER, 'signed-crx.mjs'));
    const pinned = block('alby')
      .replace(/(?<=ASSET_SHA256=")[^"]*/, createHash('sha256').update(crx).digest('hex'))
      .replace(/(?<=EXTENSION_ID=")[^"]*/, OWN_ID);
    fs.writeFileSync(path.join(dir, FOLDER, 'playwright-bootstrap.sh'), text.replace(block('alby'), pinned));
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.writeFileSync(path.join(dir, 'bin/gh'), `#!/bin/bash\necho asked >> "${dir}/asked"\nwhile [ "$1" != --output ]; do shift; done\ncp "${dir}/served.crx" "$2"\n`, { mode: 0o755 });
    const extension = path.join(dir, 'e2e/extensions/alby');
    return {
      dir, extension, kept: path.join(dir, 'e2e/extensions/.crx/alby', ASSET),
      run: (env: Record<string, string> = {}, wallet = 'alby') => {
        const r = spawnSync('bash', [path.join(dir, FOLDER, 'playwright-bootstrap.sh'), wallet], { env: { PATH: `${dir}/bin:${process.env.PATH}`, GH_TOKEN: 'none', ...env }, encoding: 'utf8' });
        const into = env.WALLET_EXTENSION_DIR ?? path.join(dir, 'e2e/extensions', wallet);
        const content = path.join(into, 'content.js');
        return {
          status: r.status, stderr: r.stderr,
          unpacked: fs.existsSync(content) ? fs.readFileSync(content, 'utf8') : null,
          files: fs.existsSync(into) ? fs.readdirSync(into).filter((f) => !f.startsWith('.')).sort() : [],
          downloads: fs.existsSync(`${dir}/asked`) ? fs.readFileSync(`${dir}/asked`, 'utf8').trim().split('\n').length : 0,
        };
      },
    };
  }

  it('every downloaded wallet has a pinned sha256 and the id of its store entry', () => {
    const blocks = [...text.matchAll(/^ {2}([a-z0-9]+)\)\n((?: {4}.*\n)+?) {4};;/gm)].filter(([, , body]) => /ASSET_NAME="[^"]+"/.test(body));
    expect(blocks.map(([, wallet]) => wallet)).toEqual(['xverse', 'unisat', 'leather', 'okx', 'phantom', 'wizz', 'alby']);
    for (const pin of [/ASSET_SHA256="([0-9a-f]{64})"/, /EXTENSION_ID="([a-p]{32})" # \S/]) {
      const pins = blocks.map(([, , body]) => pin.exec(body)?.[1]);
      expect(pins).not.toContain(undefined);
      expect(new Set(pins).size).toBe(blocks.length);
    }
  });

  it('the file is downloaded once, and checked and unpacked anew on every call', () => {
    const wallet = staged();
    expect(wallet.run()).toMatchObject({ status: 0, stderr: '', unpacked: 'the wallet', files: ['content.js', 'manifest.json'], downloads: 1 });
    fs.writeFileSync(path.join(wallet.extension, 'content.js'), 'changed since');
    fs.writeFileSync(path.join(wallet.extension, 'added.js'), 'added since');
    expect(wallet.run({ GH_TOKEN: '' })).toMatchObject({ status: 0, unpacked: 'the wallet', files: ['content.js', 'manifest.json'], downloads: 1 });
  });

  it('a kept file that is not the pinned one is downloaded again', () => {
    const wallet = staged();
    fs.mkdirSync(path.dirname(wallet.kept), { recursive: true });
    fs.writeFileSync(wallet.kept, crxOf({ archive: extensionZip('another wallet') }));
    expect(wallet.run()).toMatchObject({ status: 0, unpacked: 'the wallet', downloads: 1 });
  });

  it('another file of the same version is an error naming both checksums, and is neither unpacked nor kept', () => {
    const wallet = staged(crxOf(), crxOf({ archive: extensionZip('another wallet') }));
    const r = wallet.run();
    expect(r).toMatchObject({ status: 1, unpacked: null });
    expect(r.stderr).toMatch(/^ERROR: alby-bitcoin-wallet-v\S+\.crx has sha256 [0-9a-f]{64}, this script pins [0-9a-f]{64}$/m);
    expect(fs.existsSync(wallet.kept)).toBe(false);
  });

  it('a pinned file whose manifest names another version is an error, and nothing stays unpacked', () => {
    const r = staged(crxOf({ archive: extensionZip('the wallet', '9.9.9') })).run();
    expect(r).toMatchObject({ status: 1, unpacked: null });
    expect(r.stderr).toContain(`ERROR: manifest version (9.9.9) differs from pinned (${VERSION})`);
  });

  const good = crxOf();
  const withByte = (at: number, value: number) => { const b = Buffer.from(good); b[at] = value; return b; };
  const id = field(1, idBytes(OWN));
  const refused: Array<[string, Buffer, string]> = [
    ['a byte of the archive changed', crxOf({ signedArchive: extensionZip('what was signed') }), 'a signature does not fit the file'],
    ['bytes behind the archive', Buffer.concat([good, Buffer.from('more')]), 'a signature does not fit the file'],
    ['only a stranger\'s signature', crxOf({ keys: [STRANGER] }), `no signature by the key of ${OWN_ID}`],
    ['a stranger\'s extension', crxOf({ keys: [STRANGER], signedHeader: field(1, idBytes(STRANGER)) }), `, not for ${OWN_ID}`],
    ['no signature at all', crxOf({ keys: [] }), `no signature by the key of ${OWN_ID}`],
    ['one good signature and one that does not hold', crxOf({ unsigned: field(3, Buffer.concat([field(1, STORE.spki), field(2, sign('sha256', Buffer.from('x'), STORE.secret))])) }), 'a signature does not fit the file'],
    ['a key of another kind than its signature names', crxOf({ keys: [OWN, { ...STORE, kind: 2 }] }), 'a key is not of the kind its signature names'],
    ['the signed id twice', crxOf({ signedHeader: Buffer.concat([id, id]) }), 'the signed id is there 2 times, not once'],
    ['no signed id', crxOf({ signedHeader: Buffer.alloc(0) }), 'the signed id is there 0 times, not once'],
    ['a signed id that is too short', crxOf({ signedHeader: field(1, idBytes(OWN).subarray(0, 15)) }), 'the signed id has 15 bytes, not 16'],
    ['the signed header twice', crxOf({ unsigned: field(10000, id) }), 'the signed header is there 2 times, not once'],
    ['a field the format does not name', crxOf({ unsigned: field(7, Buffer.from('x')) }), 'the header has a field the format does not name (7, type 2)'],
    ['a whole ZIP file in the header', crxOf({ unsigned: field(4, extensionZip('from the header')) }), 'the header holds the end of a ZIP file'],
    ['a header longer than the file', Buffer.concat([good.subarray(0, 8), uint32(good.length), good.subarray(12)]), 'the header is longer than the file'],
    ['a header cut off inside a field', Buffer.concat([good.subarray(0, 8), uint32(40), good.subarray(12)]), 'is cut off'],
    ['a file cut off before the header', good.subarray(0, 11), 'this is no CRX file'],
    ['CRX version 2', withByte(4, 2), 'CRX version 2, only 3 carries a signature over all of it'],
    ['a plain ZIP file', extensionZip(), 'this is no CRX file'],
  ];
  it.each(refused)('the pinned file is not unpacked with %s', (_, crx, reason) => {
    const r = staged(crx).run();
    expect(r).toMatchObject({ status: 1, files: [] });
    expect(r.stderr).toMatch(/^ERROR: /);
    expect(r.stderr).toContain(reason);
  });

  it('files in the part of the header no signature covers never reach the folder', () => {
    const smuggled = zipOf({ 'smuggled.js': 'from the header' });
    // Without the end of the ZIP file, which the header may not hold.
    const entries = smuggled.subarray(0, smuggled.indexOf(Buffer.from('PK\x05\x06', 'latin1')));
    const crx = crxOf({ unsigned: field(4, entries) });
    expect(crx.includes('smuggled.js')).toBe(true);
    expect(staged(crx).run()).toMatchObject({ status: 0, stderr: '', files: ['content.js', 'manifest.json'] });
  });

  describe('the folder it unpacks into', () => {
    const elsewhere = (dir: string) => ({ WALLET_EXTENSION_DIR: path.join(dir, 'my wallets/alby'), WALLET_CRX_DIR: path.join(dir, 'my cache') });

    it('can be named, and so can the one the .crx is kept in', () => {
      const wallet = staged();
      expect(wallet.run(elsewhere(wallet.dir))).toMatchObject({ status: 0, unpacked: 'the wallet' });
      expect(fs.readdirSync(path.join(wallet.dir, 'my cache'))).toEqual([ASSET]);
      expect(fs.existsSync(path.join(wallet.dir, 'e2e/extensions'))).toBe(false);
      expect(wallet.run(elsewhere(wallet.dir))).toMatchObject({ status: 0, unpacked: 'the wallet', downloads: 1 });
    });

    it('may be there already when it is empty', () => {
      const wallet = staged();
      fs.mkdirSync(wallet.extension, { recursive: true });
      expect(wallet.run()).toMatchObject({ status: 0, unpacked: 'the wallet' });
    });

    it.each(['alby', 'cat21wallet'])('is left alone when it holds files the script did not put there: %s', (name) => {
      const wallet = staged();
      const folder = path.join(wallet.dir, 'e2e/extensions', name);
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, 'content.js'), 'somebody else\'s');
      const dist = path.join(wallet.dir, 'dist');
      fs.mkdirSync(dist);
      fs.writeFileSync(path.join(dist, 'manifest.json'), '{"version":"1"}');
      const r = wallet.run({ CAT21_WALLET_LOCAL_DIST: dist }, name);
      expect(r).toMatchObject({ status: 1, unpacked: 'somebody else\'s', files: ['content.js'] });
      expect(r.stderr).toContain('holds files this script did not put there');
    });

    it('takes our own wallet from its build, anew on every call', () => {
      const wallet = staged();
      const dist = path.join(wallet.dir, 'dist');
      fs.mkdirSync(dist);
      fs.writeFileSync(path.join(dist, 'manifest.json'), '{"version":"1"}');
      for (const build of ['first build', 'second build']) {
        fs.writeFileSync(path.join(dist, 'content.js'), build);
        expect(wallet.run({ CAT21_WALLET_LOCAL_DIST: dist }, 'cat21wallet')).toMatchObject({ status: 0, unpacked: build, downloads: 0 });
      }
    });
  });

  /** What `npm pack` would put into the package. */
  function packed(cwd: string): string[] {
    const [{ files }] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 })) as [{ files: Array<{ path: string }> }];
    return files.map((f) => f.path);
  }

  it('the package never ships a wallet file, unpacked or not, nor the profile of a wallet', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pinned-inputs-'));
    made.push(dir);
    for (const file of ['package.json', '.gitignore']) fs.copyFileSync(path.join(ROOT, file), path.join(dir, file));
    for (const file of ['e2e/extensions/alby/content.js', 'e2e/extensions/.crx/alby/a.crx', 'e2e/playwright/.wallet-seed/Default/a', 'e2e/ours.ts']) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), 'x');
    }
    expect(packed(dir).sort()).toEqual(['e2e/ours.ts', 'package.json']);
  });

  it('the package ships the script with its signature check, and no module of it loads either', () => {
    const shipped = packed(ROOT);
    const own = [`${FOLDER}/playwright-bootstrap.sh`, `${FOLDER}/signed-crx.mjs`];
    expect(shipped).toEqual(expect.arrayContaining(own));
    const modules = shipped.filter((f) => /^(src|dist-e2e|e2e)\/.*\.(ts|js|mjs)$/.test(f) && !own.includes(f) && f !== 'e2e/pinned-inputs.unit.spec.ts');
    expect(modules.length).toBeGreaterThan(0);
    expect(modules.filter((f) => read(f).includes('signed-crx'))).toEqual([]);
  });

  it('the workflow keeps only the .crx between runs and calls the script every time', () => {
    const steps = read('.github/workflows/e2e-playwright.yml').split(/^(?= *- )/m);
    const cached = steps.filter((step) => /uses: actions\/cache@/.test(step) && /e2e\/extensions/.test(step)).map((step) => /path: (.*)/.exec(step)![1]);
    expect(cached).toEqual(['e2e/extensions/.crx/xverse', 'e2e/extensions/.crx/${{ matrix.wallet }}', 'e2e/extensions/.crx/leather']);
    const calls = steps.filter((step) => /playwright-bootstrap\.sh/.test(step) && /run: bash/.test(step));
    expect(calls).toHaveLength(3);
    expect(calls.filter((step) => /cache-hit/.test(step))).toEqual([]);
  });
});

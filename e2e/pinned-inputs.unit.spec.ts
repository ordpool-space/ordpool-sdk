/**
 * @test-kind unit
 * Real:   package-lock.json, the workflow files
 * Faked:  nothing
 * Proves: every package of the registry is locked with its checksum, and every workflow only reads the
 *         repository and leaves no token behind
 */
import * as fs from 'node:fs';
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

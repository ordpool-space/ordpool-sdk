/**
 * @test-kind unit
 * Real:   package-lock.json
 * Faked:  nothing
 * Proves: every package of the registry is locked with its checksum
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

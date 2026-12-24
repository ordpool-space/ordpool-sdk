/**
 * @test-kind unit
 * Real:   e2e/backend-log-errors.sh, run with bash as a lane runs it
 * Faked:  the docker binary (DOCKER), a script that prints backend log lines in the format the backend's
 *         logger writes (`<timestamp> [<pid>] <PRIORITY>: <message>`, backend/src/logger.ts) or fails
 * Proves: it counts and lists exactly the ERR lines and no others, reports 0 for a clean log, reads the
 *         container of the stack E2E_PREFIX names, asks docker nothing when no stack is named, and fails when the logs cannot be read
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const SCRIPT = path.resolve(__dirname, 'backend-log-errors.sh');

/** A fake docker that records its arguments and prints `output`, or fails with `exitCode`. */
function fakeDocker(output: string, exitCode = 0): { bin: string; argsFile: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-docker-'));
  const argsFile = path.join(dir, 'args');
  const bin = path.join(dir, 'docker');
  fs.writeFileSync(path.join(dir, 'out'), output);
  fs.writeFileSync(bin, `#!/usr/bin/env bash\necho "$@" > '${argsFile}'\ncat '${path.join(dir, 'out')}'\nexit ${exitCode}\n`);
  fs.chmodSync(bin, 0o755);
  return { bin, argsFile };
}

function run(output: string, opts: { exitCode?: number; arg?: string; prefix?: string } = {}) {
  const { bin, argsFile } = fakeDocker(output, opts.exitCode);
  const env: NodeJS.ProcessEnv = { ...process.env, DOCKER: bin };
  delete env.E2E_PREFIX;
  if (opts.prefix !== '') env.E2E_PREFIX = opts.prefix ?? 'ordpool-e2e';
  const r = spawnSync('bash', [SCRIPT, ...(opts.arg ? [opts.arg] : [])], { env, encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, args: fs.existsSync(argsFile) ? fs.readFileSync(argsFile, 'utf8').trim() : null };
}

const LOG = [
  'Nov 29 18:00:01 [41] INFO: Starting Mempool Server... (fdcbbab)',
  'Nov 29 18:00:02 [41] WARN: Redis is disabled',
  'Nov 29 18:00:03 [41] ERR: connect ECONNREFUSED 127.0.0.1:3306',
  'Nov 29 18:00:04 [41] DEBUG: message mentions ERR: but is not one',
  'Nov 29 18:00:05 [41] ERR: <regtest> [Ordpool] indexer failed',
].join('\n');

describe('backend-log-errors.sh', () => {
  it('counts and lists the ERR lines only', () => {
    expect(run(LOG)).toEqual({
      status: 0,
      stdout: 'backend-log-errors: ordpool-e2e-ordpool-backend: 2 error lines\n'
        + 'Nov 29 18:00:03 [41] ERR: connect ECONNREFUSED 127.0.0.1:3306\n'
        + 'Nov 29 18:00:05 [41] ERR: <regtest> [Ordpool] indexer failed\n',
      stderr: '',
      args: 'logs ordpool-e2e-ordpool-backend',
    });
  });

  it('reports 0 for a log without error lines', () => {
    expect(run('Nov 29 18:00:01 [41] INFO: Starting Mempool Server...\n')).toMatchObject({
      status: 0, stdout: 'backend-log-errors: ordpool-e2e-ordpool-backend: 0 error lines\n',
    });
  });

  it('takes the container from the argument, or from E2E_PREFIX', () => {
    expect([run(LOG, { arg: 'my-backend' }).args, run(LOG, { prefix: 'slot3' }).args])
      .toEqual(['logs my-backend', 'logs slot3-ordpool-backend']);
  });

  it('no stack named: stops and asks docker nothing', () => {
    expect(run(LOG, { prefix: '' })).toEqual({ status: 1, stdout: '', stderr: expect.stringContaining('no regtest stack named'), args: null });
  });

  it('fails when the logs cannot be read, with docker\'s answer', () => {
    expect(run('Error response from daemon: No such container: ordpool-e2e-ordpool-backend\n', { exitCode: 1 })).toMatchObject({
      status: 1,
      stdout: '',
      stderr: 'backend-log-errors: could not read the logs of ordpool-e2e-ordpool-backend:\n'
        + 'Error response from daemon: No such container: ordpool-e2e-ordpool-backend\n',
    });
  });
});

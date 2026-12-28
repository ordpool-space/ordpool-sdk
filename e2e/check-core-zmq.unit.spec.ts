/**
 * @test-kind unit
 * Real:   e2e/check-core-zmq.sh run by bash
 * Faked:  docker, a script that prints a log which grows with every call; the lines are rbitcoin's
 * Proves: the check waits for the subscription and prints what the log says about it; without one it ends with
 *         status 1 and names the container
 */
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const SUBSCRIBED = 'core removals: subscribed to 172.18.0.2:28334';
const RETRY = 'core removals: cannot connect, trying again';

/** Runs the check; the nth look at the log finds its first n lines. */
function check(log: string[], attempts: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-core-zmq-'));
  fs.writeFileSync(path.join(dir, 'log'), log.map((line) => `${line}\n`).join(''));
  fs.writeFileSync(path.join(dir, 'docker'), [
    '#!/bin/bash', `echo "$*" >> "${dir}/asked"`, `head -n "$(wc -l < "${dir}/asked")" "${dir}/log" >&2`, '',
  ].join('\n'), { mode: 0o755 });
  const { status, stdout, stderr } = spawnSync('bash', [path.join(__dirname, 'check-core-zmq.sh'), 'the-rbitcoin'], {
    env: { PATH: `${dir}:${process.env.PATH}`, CORE_ZMQ_WAIT_ATTEMPTS: String(attempts) }, encoding: 'utf8',
  });
  const asked = fs.readFileSync(path.join(dir, 'asked'), 'utf8').trim().split('\n');
  fs.rmSync(dir, { recursive: true });
  return { status, stdout: stdout.trim().split('\n'), stderr: stderr.trim(), asked };
}

describe('check-core-zmq.sh', () => {
  it('waits until rbitcoin subscribed, and prints the lines about it', () => {
    expect(check(['started', RETRY, SUBSCRIBED, 'not read'], 5)).toEqual({
      status: 0, stdout: [RETRY, SUBSCRIBED], stderr: '', asked: Array(3).fill('logs the-rbitcoin'),
    });
  });

  it('never subscribed: status 1 with the container named', () => {
    expect(check(['started', RETRY], 2)).toEqual({
      status: 1, stdout: [RETRY], stderr: "check-core-zmq: the-rbitcoin never subscribed to bitcoind's removals", asked: Array(2).fill('logs the-rbitcoin'),
    });
  });
});

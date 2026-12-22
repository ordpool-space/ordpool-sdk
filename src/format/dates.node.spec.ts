/**
 * @test-kind unit
 * Real:   formatDate, formatDateTime
 * Faked:  the visitor's time zone and language: a process of its own for each, since a running one keeps its zone
 * Proves: a time is shown in the visitor's zone, on the day it is there, in one form whatever the language; "today"
 *         is the calendar day of `now` in that zone, not the last 24 hours
 */
import { describe, expect, it } from '@jest/globals';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';

import { formatDate, formatDateTime } from './mempool-format.js';

const CODE = ts.transpile(fs.readFileSync(path.join(__dirname, 'mempool-format.ts'), 'utf8'), { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 });

/** `date` on a page at `now`, for a visitor in `zone`: the day alone, the moment, and its title. */
function shownIn(zone: string, language: string, date: string, now: string): string[] {
  const script = `${CODE}
    const d = new Date(${JSON.stringify(date)});
    const { text, title } = exports.formatDateTime(d, new Date(${JSON.stringify(now)}));
    console.log(JSON.stringify([exports.formatDate(d), text, title]));`;
  return JSON.parse(execFileSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: zone, LANG: language, LC_ALL: language }, encoding: 'utf8' })) as string[];
}
const NBSP = '\u00a0';

describe('a moment on another day', () => {
  it.each([
    ['UTC', 'en_US.UTF-8', '2026-11-04T14:32:59Z', '2026-11-04', '14:32'],
    ['Europe/Berlin', 'de_DE.UTF-8', '2026-11-04T13:32:00Z', '2026-11-04', '14:32'],
    ['Europe/Berlin', 'de_DE.UTF-8', '2026-07-04T13:32:00Z', '2026-07-04', '15:32'],
    ['Asia/Tokyo', 'ja_JP.UTF-8', '2026-12-31T15:05:00Z', '2027-01-01', '00:05'],
    ['America/Los_Angeles', 'en_US.UTF-8', '2026-03-01T07:59:00Z', '2026-02-28', '23:59'],
  ])('%s, %s: %s', (zone, language, iso, day, time) => {
    const full = `${day}${NBSP}${time}`;
    expect(shownIn(zone, language, iso, '2027-06-01T12:00:00Z')).toEqual([day, full, full]);
  });
});

describe('today is the calendar day of now, in the zone of the visitor', () => {
  it.each([
    // Berlin is UTC+1 in winter and UTC+2 in summer; on 2026-03-29 its day has 23 hours, on 2026-10-25 it has 25.
    ['the first minute of the day', 'Europe/Berlin', '2026-12-21T23:00:00Z', '2026-12-22T22:59:00Z', '2026-12-22', '00:00', true],
    ['the last minute of the day', 'Europe/Berlin', '2026-12-22T22:59:00Z', '2026-12-22T22:59:59Z', '2026-12-22', '23:59', true],
    ['one minute ago, before midnight', 'Europe/Berlin', '2026-12-22T22:59:00Z', '2026-12-22T23:00:00Z', '2026-12-22', '23:59', false],
    ['the same two moments in another zone', 'America/Los_Angeles', '2026-12-22T22:59:00Z', '2026-12-22T23:00:00Z', '2026-12-22', '14:59', true],
    ['the same UTC day, the next day in Tokyo', 'Asia/Tokyo', '2026-12-22T14:59:00Z', '2026-12-22T15:01:00Z', '2026-12-22', '23:59', false],
    ['the day the clocks go forward', 'Europe/Berlin', '2026-03-28T23:00:00Z', '2026-03-29T21:59:00Z', '2026-03-29', '00:00', true],
    ['the evening before it, seen a day later', 'Europe/Berlin', '2026-03-28T22:59:00Z', '2026-03-29T22:00:00Z', '2026-03-28', '23:59', false],
    ['the day the clocks go back, more than 24 hours ago', 'Europe/Berlin', '2026-10-24T22:00:00Z', '2026-10-25T22:59:00Z', '2026-10-25', '00:00', true],
    ['tomorrow', 'Europe/Berlin', '2026-12-22T23:00:00Z', '2026-12-22T22:59:00Z', '2026-12-23', '00:00', false],
    ['the same day of another year', 'Europe/Berlin', '2025-12-22T12:00:00Z', '2026-12-22T12:00:00Z', '2025-12-22', '13:00', false],
  ])('%s', (_name, zone, date, now, day, time, today) => {
    const title = `${day}${NBSP}${time}`;
    expect(shownIn(zone, 'en_US.UTF-8', date, now)).toEqual([day, today ? `today${NBSP}${time}` : title, title]);
  });
});

it('an invalid date is refused, as the moment and as now', () => {
  const [bad, good] = [new Date('x'), new Date(0)];
  expect(() => formatDate(bad)).toThrow(RangeError);
  expect(() => formatDateTime(bad, good)).toThrow(RangeError);
  expect(() => formatDateTime(good, bad)).toThrow(RangeError);
});

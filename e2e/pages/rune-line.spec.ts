/**
 * @test-kind e2e
 * Real:   a Chromium page 390 pixels wide, the rune line and the sentence format of the SDK
 * Faked:  the page (one paragraph, wrapped as the apps wrap a confirmation) and the balances
 * Proves: next to a rune name that fills the line the amount stays whole on one line, and nothing runs out of the page
 */
import { expect, test } from '@playwright/test';

import { runeLine } from '../../src/cat21-core/named-asset';
import { keepNumbersOnOneLine } from '../../src/format/mempool-format';

test.use({ viewport: { width: 390, height: 800 } });

for (const name of ['UNCOMMON•GOODS', 'ABCDE•FGHIJ•KLMNO•PQRST•UVWX', 'WWWWWWW•MMMMMMM•WWWWWWW•MMMMMMM']) {
  for (const amount of ['1', '100050', '2100000000000000']) {
    test(`Rune ${name} with the amount ${amount}`, async ({ page }) => {
      const line = runeLine(name, { [name]: { amount, divisibility: 0, symbol: '⧉' } });
      const sentence = keepNumbersOnOneLine(`I know that ${line} goes to the recipient (output 0).`);
      expect(sentence).toContain(`${name} ${amount}\u00a0⧉`);
      await page.setContent('<!doctype html><body style="margin:0"><p style="margin:0 24px;font:16px Arial;overflow-wrap:anywhere"></p>');
      const seen = await page.evaluate(({ text, part }) => {
        const p = document.querySelector('p')!;
        p.textContent = text;
        const range = document.createRange();
        const from = text.indexOf(part);
        range.setStart(p.firstChild!, from);
        range.setEnd(p.firstChild!, from + part.length);
        return { linesOfTheAmount: range.getClientRects().length, runsOut: p.scrollWidth > p.clientWidth };
      }, { text: sentence, part: `${amount}\u00a0⧉` });
      expect(seen).toEqual({ linesOfTheAmount: 1, runsOut: false });
    });
  }
}

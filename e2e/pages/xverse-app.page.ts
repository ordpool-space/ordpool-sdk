/** The SDK harness plus what a page of ours shows on a phone: the wallet picker's Xverse row. Bundled by `xverse-app.spec.ts`. */
import '../playwright/fixtures/sdk-harness';
import { xverseConnector } from '../../src/wallet/connectors/xverse.connector';
import { walletPickerRows } from '../../src/wallet/wallet-picker';
import { KnownOrdinalWalletType } from '../../src/wallet/wallet.service.types';

const row = walletPickerRows({ win: window, currentUrl: location.href }).find((r) => r.wallet === KnownOrdinalWalletType.xverse)!;
const link = document.createElement('a');
link.dataset['testid'] = 'xverse';
link.textContent = row.actionLabel;
if (row.deepLink) link.href = row.deepLink;
document.body.append(link);

const accountChanges = document.createElement('p');
accountChanges.dataset['testid'] = 'account-changes';
accountChanges.textContent = '0';
document.body.append(accountChanges);
xverseConnector.onAccountChange?.(() => { accountChanges.textContent = String(Number(accountChanges.textContent) + 1); });

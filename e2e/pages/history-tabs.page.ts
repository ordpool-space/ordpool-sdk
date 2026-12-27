/** What each tab of `history-tabs.spec.ts` runs: the SDK's storage functions over the real `localStorage`, bundled by the spec. */
import { entryOfRecord, recordWalletHistory, refreshWalletHistory, removeFromWalletHistory, type WalletHistoryStores } from '../../src/history/wallet-history-store';
import { readWalletHistory, type InscribeHistoryEntry } from '../../src/history/wallet-history';
import type { HistoryNodePorts } from '../../src/history/check-history-entry';
import { historyTx } from '../../src/history/history-tx.fixtures';
import { browserInscribeHistory, inscribeHistoryRecord, readInscribeHistory, type InscribeHistoryStorage } from '../../src/inscribe/inscribe-history';

const [COMMIT, REVEAL, OTHER_COMMIT, OTHER_REVEAL] = [1, 2, 3, 4].map((coin) => historyTx(coin));
type Tx = ReturnType<typeof historyTx>;
const recordOf = (commit: Tx, reveal: Tx, createdAt: number) => inscribeHistoryRecord({ commit, reveal }, [`${reveal.txid}i0`], createdAt);
const record = recordOf(COMMIT, REVEAL, 1);
const otherRecord = recordOf(OTHER_COMMIT, OTHER_REVEAL, 2);
const entry = entryOfRecord(record);
/** The only copy of a reveal whose commit a wallet outside the browser holds. */
const exported: InscribeHistoryEntry = { ...entryOfRecord(otherRecord), commit: { txid: OTHER_COMMIT.txid, hex: null }, commitInputs: [`${COMMIT.txid}:0`], status: 'exported' };

const own = browserInscribeHistory(() => localStorage, 'own');
const earlier = browserInscribeHistory(() => localStorage, 'earlier');
const node: HistoryNodePorts = {
  txStatus: async () => 'mempool',
  spenderOf: async () => ({ by: null }),
  txHex: async () => { throw new Error('unknown'); },
  tipHeight: async () => 100,
  blockHeightOf: async () => 1,
  refusalOf: async () => null,
  sendTransaction: async () => 'txid',
};

let letGo = (): void => undefined;
/** `storage`, whose `nth` load hands its value on only after `letGo`: the moment between reading a list and saving it. */
function heldAt(storage: InscribeHistoryStorage, nth: number): InscribeHistoryStorage {
  let loads = 0;
  return {
    ...storage,
    load: async () => {
      const value = await storage.load();
      if (++loads === nth) {
        document.title = 'holding';
        await new Promise<void>((resolve) => { letGo = resolve; });
      }
      return value;
    },
  };
}
const both = (storage: InscribeHistoryStorage): WalletHistoryStores => ({ storage, earlier });

const work = {
  'refresh the list': () => refreshWalletHistory(both(heldAt(own, 2)), node),
  'take an entry off': () => removeFromWalletHistory(both(heldAt(own, 1)), COMMIT.txid),
  'add an entry': () => recordWalletHistory(heldAt(own, 1), entry),
  'take a record off': () => removeFromWalletHistory({ storage: own, earlier: heldAt(earlier, 1) }, COMMIT.txid),
  'refresh both lists, read from the earlier one': () => refreshWalletHistory({ storage: own, earlier: heldAt(earlier, 2) }, node),
  'keep an export': () => recordWalletHistory(own, exported),
  /** What a tab does that knows nothing but records. */
  'keep a record': () => earlier.exclusive(async () => earlier.save([otherRecord, ...readInscribeHistory(await earlier.load())])),
  'refresh without waiting': () => refreshWalletHistory(both(own), node),
};

const tab = {
  fill: () => { void own.save([entry]); void earlier.save([record]); },
  start: (name: keyof typeof work) => {
    document.title = 'working';
    void work[name]().then(() => { document.title = 'done'; }, (err: unknown) => { document.title = `failed: ${String(err)}`; });
  },
  letGo: () => letGo(),
  /** Whether another tab waits for a list this one holds. */
  waited: async () => ((await navigator.locks.query()).pending ?? []).length > 0,
  kept: async () => ({
    own: readWalletHistory(await own.load()).map((e) => e.status),
    earlier: readInscribeHistory(await earlier.load()).map((r) => r.commit.txid === OTHER_COMMIT.txid),
  }),
};
export type HistoryTab = typeof tab;
Object.assign(window, { tab });

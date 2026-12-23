# Wallet history: what a page has to do

The SDK keeps what a wallet sent or exported (`src/history/`): an inscribe with both signed transactions, a cat mint with its one. Once a block has it, only the ids stay. The page brings the storage, shows the list and asks the node.

## Setting it up

```ts
const api = 'https://api.ordpool.space/api';
const history: WalletHistoryStores = {
  // A new key. The list of inscribe records keeps its own key and is passed as `earlier`.
  storage: browserInscribeHistory(() => localStorage, 'wallet-history-mainnet'),
  earlier: browserInscribeHistory(() => localStorage, 'signed-reveals-mainnet'), // null when the page never kept one
};
const node = esploraHistoryNode([api]);
const transport = esploraInscribeTransport([api], { history });

const mint = new Cat21MintOrchestrator({
  history,
  broadcast: broadcastVia((body) => fetch(`${api}/tx`, { method: 'POST', body })),
  txStatus: esploraTxStatus([api]),
  // getUtxos, scan, catUtxoContent, network, fundingTopology as in every flow
});
```

One key per network, and a different one for `earlier`. `txStatus` is required on the mint, transfer and accept-bid orchestrators: a wallet outside the browser can send what it signed by itself, and only the node can tell that from a coin somebody else spent.

- The node has the transaction: the action resolves with its txid, no error is shown.
- It does not, or does not answer: the action rejects with the code `mint-coin-spent`, `transfer-coin-spent` or `accept-coin-spent`. Show `userMessage`, and add nothing about whether anything was sent.

`historyError` on the mint snapshot says that the cat was sent and could not be kept in the list. It is not a failed mint.

## Several tabs

Every tab reads and writes the same lists. `browserInscribeHistory` keeps the tabs apart with a Web Lock per key, which browsers offer only to pages served over https or from localhost. Without it the work is kept apart within one page only. A storage of your own has to bring `exclusive`; `pageQueue()` is one for a value no other tab can reach.

## Showing the list

1. `loadWalletHistory(history)` gives the entries at once, `refreshWalletHistory(history, node)` asks the node, sends a missing reveal and saves the outcome.
2. Show the entries for which `entryBelongsTo(entry, wallet)` holds. An entry without a readable address is always shown.
3. `historySentence(entry, checked[historyEntryTxid(entry)]?.finding)` gives the sentence and the action. Button texts are in `HISTORY_ACTION_LABELS`.
   - `resend`: `resendFromWalletHistory(history, txid, node, transport)`; `failure` is null when it worked.
   - `remove`: `removeFromWalletHistory(history, txid)`.
   - `discard`: the same, after the person confirmed `DISCARD_EXPORT_CONFIRMATION`. Offered only while the node does not know the commit, which is why there is no button before the first refresh.
4. A finding `exported-obsolete` belongs to an entry that is already gone: keep its row until the next load and show the sentence there.
5. Entries in `unreadable` stay stored. Say that they are there, never delete them.

A waiting cat has no number and no traits yet. Its picture is `MooncatParser.parsePlaceholder()` of `ordpool-parser`; the history stores none.

## Exporting an inscription

- Show `EXPORT_COMMIT_WARNING` beside the exported commit.
- With parents or a chosen sat the wallet signs twice, the reveal first. `signing.what` on the snapshot names the open request: show the warning only while it is `commit`.
- The reveal is stored before the commit is handed out. `export-not-saved` means nothing was handed out; show its `userMessage`.
- Refresh in a calm rhythm for as long as the export dialog is open, and on every load of the page. That is what sends the reveal when the wallet sent the commit by itself.

## When the outcome is unknown

An inscribe can reject with `commit-outcome-unknown`. The error carries both signed transactions in `signedPair`. **If `details.kept` is `false`, the browser could not keep them: show `signedPair.reveal` with a button that copies it. Without that button the sentence must not be shown**, because it asks the person to copy.

"Nothing was sent" is only true when `inscribeSentNothing(error, wallet.type)` says so.

## Before a page goes back to an older version

A version that knows only the records under the other key sees neither the entries kept here nor the exported ones. Check first that nobody waits for a second transaction that only this list holds.

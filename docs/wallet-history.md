# Wallet history: what a page has to do

The SDK keeps what a wallet sent or exported (`src/history/`): an inscribe with both signed transactions and the one-time key of the amount set aside for the second, a cat mint with its one transaction. Until it has six confirmations the entry holds all of that; after them only the ids stay. The page brings the storage, shows the list and asks the node.

## Requirements

- **The page is served over https** (or from localhost). Several tabs read and write the same lists, and `browserInscribeHistory` keeps them apart with a Web Lock per key. Browsers offer Web Locks only to such pages. Without them two tabs writing in the same moment can overwrite each other, and with it the only copy of a second transaction or of a key; the work is then kept apart within one page only.
- **A storage of your own brings `exclusive`** with the same promise. `pageQueue()` is one for a value no other tab can reach. It is not reentrant.
- One key per network, and a different one for `earlier`. Two lists under one key would wait for each other forever.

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
  broadcast: broadcastVia((body) => fetch(`${api}/tx`, { method: 'POST', body, signal: AbortSignal.timeout(30_000) })),
  txStatus: esploraTxStatus([api]),
  // getUtxos, scan, catUtxoContent, network, fundingTopology as in every flow
});
```

Give your own `broadcast` a time limit, as above: without one a server that never answers holds the page for good. A request that runs into it counts as an unknown outcome, because the server may have taken the transaction. A `broadcast` that asks several servers reports one answer, never the texts of several joined into one: a refusal of the first server says nothing about the second, and the reason is read from the text.

`txStatus` is required on the mint, transfer and accept-bid orchestrators: a wallet outside the browser can send what it signed by itself, and only the node can tell that from a coin somebody else spent.

- The node has the transaction: the action resolves with its txid, no error is shown.
- It does not, or does not answer: the action rejects with the code `mint-coin-spent`, `transfer-coin-spent` or `accept-coin-spent`. Show `userMessage`, and add nothing about whether anything was sent.

`historyError` on the mint snapshot says that the cat was sent and could not be kept in the list. It is not a failed mint.

## Showing the list

1. `loadWalletHistory(history)` gives the entries at once, `refreshWalletHistory(history, node)` asks the node, sends a missing reveal and saves the outcome.
2. Show the entries for which `entryBelongsTo(entry, wallet)` holds. An entry without a readable address is always shown.
3. `historySentence(entry, checked[historyEntryTxid(entry)]?.finding)` gives the sentence and the action. Button texts are in `HISTORY_ACTION_LABELS`.
   - `resend`: `resendFromWalletHistory(history, txid, node, transport)`; `failure` is null when it worked.
   - `remove`: `removeFromWalletHistory(history, txid)`.
   - `discard`: the same, after the person confirmed `DISCARD_EXPORT_CONFIRMATION`. Offered only while the node does not know the commit, which is why there is no button before the first refresh.
4. A finding `exported-obsolete` belongs to an entry that is already gone: keep its row until the next load and show the sentence there.
5. `unreadable` is how many stored values are no entries. They stay stored. Say that they are there, never delete them. The SDK returns only their number, because such a value may hold a one-time key.
6. An entry with `amountWaits` or `amountBack` is an inscription that is impossible and whose amount can be fetched back or is on its way. Its sentence says so and it has no button: the row of `OpenSends` has the one that fetches it, and removing the entry would remove the key.

### The one-time key

Every inscribe has a random key of its own, a batch one for all. It can spend the amount set aside for the second transaction until that is spent, and nothing else of the wallet. The history stores it in the same write as the signed pair, before the first transaction leaves the page or is handed to a wallet outside the browser. What cannot be stored is not sent.

- `loadWalletHistory` and `refreshWalletHistory` return entries without it, and no error, log or copyable text of the SDK carries it. Never read the storage around them.
- It is deleted once the inscription or the way back of the amount has six confirmations, when surely nothing was sent, and when the person removes the entry. The first transaction alone never deletes it.

A waiting cat has no number and no traits yet. Its picture is `MooncatParser.parsePlaceholder()` of `ordpool-parser`; the history stores none.

## Exporting an inscription

- Show `EXPORT_COMMIT_WARNING` beside the exported commit.
- With parents or a chosen sat the wallet signs twice, the reveal first. `signing.what` on the snapshot names the open request: show the warning only while it is `commit`.
- The reveal is stored before the commit is handed out. `export-not-saved` means nothing was handed out; show its `userMessage`.
- Refresh in a calm rhythm for as long as the export dialog is open, and on every load of the page. That is what sends the reveal when the wallet sent the commit by itself.

## When the outcome is unknown

An inscribe can reject with `commit-outcome-unknown`. The error carries both signed transactions in `signedPair`. **If `details.kept` is `false`, the browser could not keep them: show `signedPair.reveal` with a button that copies it. Without that button the sentence must not be shown**, because it asks the person to copy.

"Nothing was sent" is only true when `inscribeSentNothing(error, orchestrator.getSnapshot().commitHandedOut)` says so.

## What may still be on its way

`OpenSends` holds what this page sent, or may have sent, and somebody still has to look after. An entry survives a disconnect, another account, another view, `reset()` and an empty form. It goes when the person closes it.

```ts
// One per loaded page, never one per view.
const openSends = new OpenSends((network) => esploraHistoryNode([apiOf(network)]));

const transfer = new Cat21TransferOrchestrator({ openSends, history /* and the rest */ });
openSends.subscribe((open) => render(open));
```

- `openSends` is required on the mint, transfer, accept-bid and inscribe orchestrators. All of a page share the same object. A bid needs none, the page sends nothing for it.
- **Show the list in one place that every view has**, not inside the form that sent it. Somebody who goes from a transfer to the gallery still has to see it.
- Show `sentence`, `sendingAddress` (shortened, with a tooltip) and, when it is known, `txid` as a link. The entry is there for every connected account, so without the address it reads as the present one's.
- `replacedTxids` names the first transactions of an inscribe that the wallet replaced. A page that kept the id of its payment looks for it in `txid` and there. `successResult` on the snapshot follows by itself.
- `state` is `unclear`, `sent` or `replaced`. `failureCode` and `lastError` are for logs.
- `close(id)` answers `false` for an entry that holds the only copy of a second transaction (`second.onlyCopy`). Offer that text for copying, ask `ONLY_COPY_QUESTION`, and pass `{ losesOnlyCopy: true }` after "Close anyway".
- `openSends.isPageNeeded` is true while only this page holds something that is still needed, because the browser had no room for it. Ask before the page is left (`beforeunload`) while it is true. It also counts entries the list does not show: a success its flow shows, and one the person closed. `subscribe` tells when it changes.
- `feeWarning`, on an entry and on the snapshot of an inscribe, is a sentence to show while it is not null. It changes once the second transaction was made again, and it is null while another transaction spends the coin of the first one, so show the field and never a sentence of your own.
- Before the same coin or cat is sent again, compare it with `coins`.

A success stands with its flow for as long as the flow shows it, and moves to the list when the flow forgets it.

### Getting an amount back

A wallet can replace the first transaction of an inscribe by one that sets aside too little for the second. It can also pay with other sats than the ones the person saw, or a coin the second transaction needs beside the first, like a parent, can be spent elsewhere. Once a block makes the inscription impossible and the amount is still there, `amountBack` on the entry is `offered`, on the page that began the inscribe and on every later one in the same browser. While the second transaction can still go through nothing is offered.

The amount goes to the payment address of the wallet that began the inscribe. When a cat, an inscription, a rare sat or a rune is on it, all of it goes to the ordinals address of that wallet. Both addresses come from the stored entry, so the connected wallet does not matter. An entry without one of them offers nothing.

1. Ask for `previewAmountBack(id, feeRate)` and show `amountSats`, `feeSats` and the line of `amountBackToLine(address)`: `label` and `short`, with `full` in the tooltip. Ask again when the fee rate changes. It is null when the entry has no amount to get back.
2. While `blocked` is not null, show it and keep the button off; `amountSats`, `feeSats` and `address` are null then. `blockedBy` says what helps:
   - `unread`: the coin could not be read, so ask for the preview again after a while.
   - `fee`: the fee would leave less than an output may hold. Ask again when the fee rate changes.
   - `too-small`: that is so even at the lowest fee rate. Do not ask again. `sentence` of the entry changes with it, so show that field and never a sentence of your own.
3. While `assetConsentRequest` is not null, show it like every other one, with its checkbox. It names what would go to the miner.
4. The button is `GET_AMOUNT_BACK`. It calls `getAmountBack(id, feeRate, consents)`, which reads the coin once more and rejects with an `AmountBackError`; show its `userMessage`.

After that `amountBack` is `sent`, and `txid` is the transaction that brings the amount. Show it with `amountBackTransactionLine(txid)`; whether `short` is a link is up to the page. The history keeps it, so it is sent again by itself while the node does not know it, also by a later page. When the browser could not store it, `lastError` says why, and only the present page sends it again. When nobody can say whether it went out, `state` is `unclear`; when the node refuses it then, the amount is `offered` again.

Closing the entry needs no question: the next page offers the amount again. While the browser had no room for it only this page can do that, so `isPageNeeded` stays true, and the list goes on storing it also once the entry is closed.

### The same content again

`openInscribes` on the inscribe snapshot names the inscribes of the present content that may have been sent without the person knowing it. While it is not empty:

1. show the warning of `REPEAT_INSCRIBE` (`file`, `files` or `cube`) with its checkbox, and keep the button off until it is ticked;
2. pass the ids the person saw: `mint(prompt, { repeats: openInscribes })`.

Without them the call is refused as `repeat-not-confirmed` before the wallet is asked, also when another entry came up between the tick and the click. An inscribe that was handed to a wallet outside the browser counts as well, even after a declined signature: that wallet can send it at any time.

An inscribe that began unclear goes on counting once the node knows it, because then a second one surely pays twice. It ends when

- the person closes the entry while it says that it was sent. One closed before that counts until the page is left;
- another transaction in a block spent its coin (`replaced`);
- after a reload, its block has six confirmations. Until then every inscribe of this content in the wallet history counts, also one whose success the person saw, because the history does not keep what was shown.

An inscribe that succeeded in front of the person does not count while that page is open.

The content decides whether two inscribes are the same, not the fee, the coin, the postage or the recipient. A page that renders its file has to give the same bytes for the same thing.

### What the node is asked

One object asks for the whole page, and only while an entry is open and the page is visible: 15 seconds after an entry came up, then after twice the time each, up to every 4 minutes, and never two entries within 5 seconds. A state that changes starts again at 15 seconds. It ends once the transaction is in a block, was replaced, or the person closed the entry. What the browser could not store is asked about until its block has six confirmations, because the page is needed again when that block falls out of the chain. A closed inscribe is still asked about, because it goes on warning before a repeat; nothing is sent for it.

A pair the browser had no room for is stored by the list itself, with its one-time key, as soon as there is room. Until then `second.onlyCopy` holds the second transaction. A page that keeps such a pair on its own cannot store the key with it, so it leaves the storing to the list.

`sent` falls back to `unclear` only after the node said twice, at least a minute apart, that it does not know the transaction. An error or a timeout changes nothing.

### After a reload

The list lives in the memory of the page. Afterwards it takes the open mints and inscribes from the wallet history. What the node knows by then is not listed, the history shows it; an inscribe still counts for `openInscribes`. With the stored key an inscribe is looked after as before: when only the fee of its first transaction was raised, the second one is made again and sent, and an amount to get back is offered. The orchestrators pass what reads the coin, and they take the history over when the coins of a connected wallet are loaded. A page that shows the history without a wallet calls `openSends.adopt(history, network, { scan, catUtxoContent })` when it starts: getting an amount back needs no wallet, so the button is there with the sentence. The orchestrators then take the same list. A transfer and an accepted bid are not in it any more, because the wallet history keeps neither.

## Before a page goes back to an older version

A version that knows only the records under the other key sees neither the entries kept here nor the exported ones. A version that knows this list but not the key drops the key from every entry it writes, and an amount that waited for it is lost. Check first that nobody waits for a second transaction or an amount that only this list holds.

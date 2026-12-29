/**
 * What the coin paying for a mint or an inscription carries, as the parts of a
 * sentence, read from the request for that coin alone.
 */
import type { AssetConsentItem, AssetConsentRequest } from '../cat21-core/asset-consent.js';
import { countAssets, joinAssetNames, joinTold, nameInSentence, tell, type AssetKind, type AssetMention, type NamedAsset, type ToldSentence } from '../cat21-core/asset-names.js';

/** `nameInSentence` for an asset that carries its full name as `text`. */
export function shortName({ kind, id, text }: { kind: AssetKind; id: string; text: string }): string {
  return nameInSentence({ kind, id, name: text });
}

const mentionOfItem = ({ kind, id, text, link }: AssetConsentItem): AssetMention => ({ name: shortName({ kind, id, text }), asset: { kind, id, name: text, link } });
const mentionOfAsset = (asset: NamedAsset): AssetMention => ({ name: shortName({ ...asset, text: asset.name }), asset });

export interface FundingCarries {
  /** What sits on the sat the new inscription or cat goes onto and leaves with it. */
  landing: AssetMention[];
  /** What leaves the wallet from elsewhere on the coin. */
  away: AssetMention[];
  /** The count of rare sats beyond the list, some of which can leave; null when the list is whole. */
  moreRare: ToldSentence | null;
  /** "The coin paying for this mint carries …", without a full stop; null when nothing leaves from elsewhere on the coin. */
  lead: ToldSentence | null;
}

export function fundingCarries(request: AssetConsentRequest): FundingCarries {
  const subject = request.action === 'mint' ? 'cat' : 'inscription';
  const paying = request.action === 'mint' ? 'this mint' : 'this inscription';
  const landing = [
    ...(request.reinscription?.items ?? []).map(mentionOfAsset),
    ...request.items.filter((i) => i.carrying !== undefined).map(mentionOfItem),
  ];
  const away = request.items.filter((i) => i.carrying === undefined).map(mentionOfItem);
  const moreRare = request.moreRareSats ? countAssets('rare-sat', request.moreRareSats.items, false) : null;
  // Of rare sats beyond the list only some may leave, which is said as such.
  const clauses = [
    ...(away.length > 0 ? [tell`${joinAssetNames(away)}, which ${away.length > 1 ? 'leave' : 'leaves'} your wallet with this transaction`] : []),
    ...(moreRare ? [tell`${moreRare}, some of which can leave your wallet with this transaction`] : []),
  ];
  const onLanding = landing.length > 0 ? [tell`${joinAssetNames(landing)} on the sat the new ${subject} goes onto`] : [];
  const lead = clauses.length > 0 ? tell`The coin paying for ${paying} carries ${joinTold([...onLanding, ...clauses], ', and ')}` : null;
  return { landing, away, moreRare, lead };
}

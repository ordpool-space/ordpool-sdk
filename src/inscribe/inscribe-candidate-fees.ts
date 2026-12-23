/**
 * The inscribe flow's per-coin fee rows, from the same simulation that decides
 * whether a coin covers. Internal: the orchestrator writes them into its
 * snapshot as `candidateFees`.
 */
import type { CandidateFeeRow } from '../cat21-fee/candidate-fees.js';
import type { SentencePart } from '../format/amount-sentence.js';
import { InscribeInputError, inscribeUserMessage } from './inscribe-errors.js';
import type { InscribeUtxoSimulation } from './inscribe-mint-orchestrator.js';

/**
 * Why the builder refused a coin, unless it is only too small at this rate:
 * that case is the rate's to explain ("too small at 5 sat/vB"), not a refusal.
 */
export function builderRefusal(err: unknown): { unavailableReason?: string; unavailableReasonParts?: SentencePart[] } {
  if (!(err instanceof InscribeInputError)) return { unavailableReason: inscribeUserMessage(err) };
  return err.code === 'insufficient-funds' ? {} : { unavailableReason: err.userMessage, unavailableReasonParts: err.userMessageParts };
}

/**
 * One fee row per simulated coin, read from its `preview`: the figures the
 * card shows are the ones the preview shows, and a coin without a preview
 * (it cannot fund the inscription) has no fee.
 */
export function candidateFeesOf(simulations: readonly InscribeUtxoSimulation[]): CandidateFeeRow[] {
  return simulations.map(({ utxo, preview, unavailableReason, unavailableReasonParts }) => ({
    txid: utxo.txid,
    vout: utxo.vout,
    finalFeeSats: preview ? preview.totalFeeSats : null,
    vsize: preview ? preview.commitVsize + preview.revealVsize : null,
    absorbedSubDustSats: preview ? preview.absorbedSubDustSats : null,
    unavailableReason: unavailableReason ?? null,
    ...(unavailableReasonParts ? { unavailableReasonParts } : {}),
  }));
}

import { inWorkingBalance, type HeadlineBasis } from "../headlineBasis";
import type { MonthKey } from "./envelope";

/** The pure half of `mismatchClues.ts`, apart so a unit test needs no database. */

/** How one register row would account for an account's whole mismatch. */
export type CandidateReading =
  /** In the register since the start month, and not (or not yet) at the bank. */
  | "extra-since-start"
  /** Dated before the start month, so it moves the balance but is not a row since start. */
  | "dated-before-start";

/**
 * Whether `row` alone would close a mismatch of `mismatchCents`, and how.
 *
 * A mismatch is `working − opening − rows since start`, so a row matters only when it sits
 * in exactly one of `working` and `rows since start` — in both, it cancels; in neither, it
 * is not in the arithmetic at all. `basis` says whether it is in `working`
 * (`inWorkingBalance`): on a live-fed account no posted row is, whatever its date.
 *
 * - Since start, outside the working balance, amount `−mismatch`: the register counts it
 *   and the bank does not. Deleting it (a duplicate, a hold that dropped) closes the gap.
 * - Before start, inside the working balance, amount `+mismatch`: it moves the balance but
 *   is not a row since start — misdated, or imported after the opening was recorded.
 *
 * A row of `+mismatch` since start is the *other* copy of what is missing, not the cause,
 * so it is not a candidate.
 */
export function candidateReading(
  mismatchCents: number,
  startMonth: MonthKey,
  basis: HeadlineBasis,
  row: { transactionDate: string; amountCents: number; pending: boolean },
): CandidateReading | null {
  if (mismatchCents === 0) return null;
  const sinceStart = row.transactionDate >= startMonth;
  if (sinceStart === inWorkingBalance(basis, row)) return null;
  if (sinceStart && row.amountCents === -mismatchCents) return "extra-since-start";
  if (!sinceStart && row.amountCents === mismatchCents) return "dated-before-start";
  return null;
}

/**
 * Which register rows an account's headline balance is made of (`listAccounts`).
 *
 * The headline is a live bank figure when a feed reports one, else the latest statement's
 * close plus the rows after it, else the register's own sum. Those three count very
 * different rows, so anything reasoning about "would this row move the balance" has to ask
 * which one it is looking at — a 2022 row cannot move a balance the bank reported yesterday.
 */
export type HeadlineBasis =
  /** The bank's posted figure; the working balance adds the pending rows on top. */
  | { kind: "live" }
  /** The latest statement's close plus every money row dated after its period end. */
  | { kind: "statement"; periodEnd: string }
  /** The sum of every money row in the register. */
  | { kind: "ledger" };

export function headlineBasisOf(account: {
  syncedBalanceAsOf: Date | null;
  statementPeriodEnd: string | null;
}): HeadlineBasis {
  if (account.syncedBalanceAsOf !== null) return { kind: "live" };
  if (account.statementPeriodEnd !== null) {
    return { kind: "statement", periodEnd: account.statementPeriodEnd };
  }
  return { kind: "ledger" };
}

/**
 * Whether adding or removing this money row moves the account's working balance.
 *
 * On a live account only pending rows do: posted rows are the bank's to count, and the
 * working balance is the bank's posted figure plus the pending (`accountBalanceView`). A
 * hold the bank has confirmed posted is inside that figure already, so it counts too. The
 * caller must already have dropped superseded holds, which count nowhere.
 */
export function inWorkingBalance(
  basis: HeadlineBasis,
  row: { transactionDate: string; pending: boolean },
): boolean {
  switch (basis.kind) {
    case "live":
      return row.pending;
    case "statement":
      return row.transactionDate > basis.periodEnd;
    case "ledger":
      return true;
  }
}

import { and, desc, eq, gte, isNotNull, lt, not, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { financeAccounts, financeAuditEvents, financeTransactions } from "@/db/schema";
import type { FinanceExecutor } from "../dbExecutor";
import { centsToNumericString, numericStringToCents } from "../money";
import type { HeadlineBasis } from "../headlineBasis";
import { moneyRows } from "../splitRows";
import {
  notSupersededPending,
  type AccountMismatch,
  type BudgetMismatch,
} from "./accountDrift";
import type { MonthKey } from "./envelope";
import { candidateReading, type CandidateReading } from "./mismatchCandidate";

/**
 * Evidence for *why* an account disagrees with the bank, for the Accounts drawer the Budget
 * warning's Review button opens. `loadBudgetMismatch` says how far off an account is; this
 * says where to look.
 *
 * Two kinds of evidence, both cheap and both exact:
 *
 * - **Rows whose amount alone accounts for the whole gap.** A mismatch is
 *   `working − opening − rows since start`, so one row can explain it in two ways (see
 *   `candidateReading`). Most real mismatches are one row, so an exact-amount match is
 *   usually the answer; a near miss (a hold that posted with a tip) is not guessed at.
 * - **The last audited write that moved this account's mismatch.** Every finance write
 *   records each account's mismatch before and after (`captureFinanceMoneyCheckpoint`), so
 *   the write that made the gap appear — a sync, an import, a delete — is already on file.
 *   Per account, not the budget's total: a sync that settles one account's gap moves the
 *   total, and naming it under another account's gap sends the reader to the wrong bank.
 */

export type MismatchCandidate = {
  transactionId: string;
  transactionDate: string;
  description: string;
  amountCents: number;
  pending: boolean;
  reading: CandidateReading;
};

export type MismatchChange = {
  eventId: string;
  summary: string;
  occurredAt: Date;
  beforeCents: number;
  afterCents: number;
};

export type MismatchClues = {
  startMonth: MonthKey;
  /** Keyed by account id; only accounts whose mismatch is non-zero appear. */
  candidatesByAccount: Readonly<Record<string, readonly MismatchCandidate[]>>;
  /**
   * Keyed by account id, for the off accounts that have one. Absent where no recorded write
   * moved that account's mismatch — including every gap older than the per-account record.
   */
  lastChangeByAccount: Readonly<Record<string, MismatchChange>>;
};

/** Enough to pick from without turning the drawer into a second Register. */
const CANDIDATES_PER_ACCOUNT = 5;

export async function loadMismatchClues(
  userId: string,
  startMonth: MonthKey | null,
  mismatch: BudgetMismatch,
  supersededTransactionIds: readonly string[],
  executor: FinanceExecutor = db,
): Promise<MismatchClues | null> {
  const off = mismatch.accounts.filter((account) => account.mismatchCents !== 0);
  if (!startMonth || off.length === 0) return null;

  const perAccount = await Promise.all(
    off.map(async (account) => {
      const [candidates, change] = await Promise.all([
        candidateRows(userId, startMonth, account, supersededTransactionIds, executor),
        lastMismatchChange(userId, account.accountId, executor),
      ]);
      return { accountId: account.accountId, candidates, change };
    }),
  );

  return {
    startMonth,
    candidatesByAccount: Object.fromEntries(
      perAccount.map((entry) => [entry.accountId, entry.candidates]),
    ),
    lastChangeByAccount: Object.fromEntries(
      perAccount.flatMap((entry) =>
        entry.change ? [[entry.accountId, entry.change] as const] : [],
      ),
    ),
  };
}

/**
 * The SQL twin of `inWorkingBalance`: whether a row of this account is inside its working
 * balance. Kept beside the one query that needs it; `candidateRows` checks every row it
 * selects against the TypeScript rule, so the two cannot drift apart unnoticed.
 */
function inWorkingBalanceSql(basis: HeadlineBasis): SQL {
  switch (basis.kind) {
    case "live":
      return sql`${financeTransactions.pending}`;
    case "statement":
      return sql`${financeTransactions.transactionDate} > ${basis.periodEnd}`;
    case "ledger":
      return sql`true`;
  }
}

/**
 * One off account's rows that alone would close its gap, newest first, at most
 * {@link CANDIDATES_PER_ACCOUNT}.
 *
 * The query selects exactly what `candidateReading` accepts — a row since start outside
 * the working balance at `−mismatch`, or a row before start inside it at `+mismatch` —
 * rather than every row of the gap's size. Filtering afterwards let rows that cancel out
 * (every since-start row of a ledger account is in both terms) fill the window and push
 * out the older row that was the answer. Per account, so one account's rows cannot crowd
 * out another's either.
 */
async function candidateRows(
  userId: string,
  startMonth: MonthKey,
  account: AccountMismatch,
  supersededTransactionIds: readonly string[],
  executor: FinanceExecutor,
): Promise<MismatchCandidate[]> {
  const inWorking = inWorkingBalanceSql(account.basis);
  const rows = await executor
    .select({
      transactionId: financeTransactions.id,
      transactionDate: financeTransactions.transactionDate,
      description: financeTransactions.description,
      bankDisplayName: financeTransactions.bankDisplayName,
      amount: financeTransactions.amount,
      pending: financeTransactions.pending,
    })
    .from(financeTransactions)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeTransactions.accountId))
    .where(
      and(
        eq(financeTransactions.userId, userId),
        eq(financeAccounts.userId, userId),
        eq(financeTransactions.accountId, account.accountId),
        moneyRows,
        notSupersededPending(supersededTransactionIds),
        or(
          and(
            gte(financeTransactions.transactionDate, startMonth),
            not(inWorking),
            eq(
              financeTransactions.amount,
              centsToNumericString(-account.mismatchCents),
            ),
          ),
          and(
            lt(financeTransactions.transactionDate, startMonth),
            inWorking,
            eq(financeTransactions.amount, centsToNumericString(account.mismatchCents)),
          ),
        ),
      ),
    )
    .orderBy(desc(financeTransactions.transactionDate), desc(financeTransactions.id))
    .limit(CANDIDATES_PER_ACCOUNT);

  return rows.map((row): MismatchCandidate => {
    const amountCents = numericStringToCents(row.amount);
    if (amountCents === null) {
      throw new Error(`Transaction ${row.transactionId} has a non-numeric amount`);
    }
    const reading = candidateReading(account.mismatchCents, startMonth, account.basis, {
      transactionDate: row.transactionDate,
      amountCents,
      pending: row.pending,
    });
    if (!reading) {
      throw new Error(
        `Transaction ${row.transactionId} was selected as a mismatch candidate that candidateReading rejects: inWorkingBalanceSql has drifted from inWorkingBalance`,
      );
    }
    return {
      transactionId: row.transactionId,
      transactionDate: row.transactionDate,
      description: row.bankDisplayName ?? row.description,
      amountCents,
      pending: row.pending,
      reading,
    };
  });
}

/**
 * The newest audited write whose before and after checkpoints disagree on one account's
 * mismatch. Both sides must carry the figure: events from before checkpoints recorded it
 * have none, and null → number (the account joining the budget) is not a drift.
 */
async function lastMismatchChange(
  userId: string,
  accountId: string,
  executor: FinanceExecutor,
): Promise<MismatchChange | null> {
  const path = `{budgets,0,mismatchByAccountCents,${accountId}}`;
  const before = sql<string | null>`${financeAuditEvents.beforeCheckpoint} #>> ${path}`;
  const after = sql<string | null>`${financeAuditEvents.afterCheckpoint} #>> ${path}`;
  const [row] = await executor
    .select({
      eventId: financeAuditEvents.id,
      summary: financeAuditEvents.summary,
      occurredAt: financeAuditEvents.occurredAt,
      beforeCents: before,
      afterCents: after,
    })
    .from(financeAuditEvents)
    .where(
      and(
        eq(financeAuditEvents.userId, userId),
        isNotNull(before),
        isNotNull(after),
        sql`(${before})::numeric <> (${after})::numeric`,
      ),
    )
    .orderBy(desc(financeAuditEvents.occurredAt), desc(financeAuditEvents.id))
    .limit(1);
  if (!row) return null;
  return {
    eventId: row.eventId,
    summary: row.summary,
    occurredAt: row.occurredAt,
    beforeCents: Number(row.beforeCents),
    afterCents: Number(row.afterCents),
  };
}

import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { db } from "@/db";
import { financeAccounts, financeStatements, financeTransactions } from "@/db/schema";
import { describeWithDatabase } from "@/lib/testing/database";
import { testUsers } from "@/lib/testing/users";
import type { FinanceMoneyCheckpoint } from "../audit/types";
import { writeFinanceAuditEvent } from "../audit/writes";
import { loadBudgetMismatch } from "./accountDrift";
import { loadMismatchClues } from "./mismatchClues";
import { seedBudget } from "./mutations";

const describeDb = await describeWithDatabase("budget mismatch clues");

const makeUser = testUsers("mismatch-clues");

const TODAY = "2026-08-22";
const MONTH = "2026-08-01";

async function addAccount(userId: string) {
  const [row] = await db
    .insert(financeAccounts)
    .values({
      userId,
      name: "Checking",
      kind: "checking",
      offBudget: false,
      externalSource: "test",
      externalKey: `acc-${crypto.randomUUID()}`,
    })
    .returning({ id: financeAccounts.id });
  return row.id;
}

async function addTx(userId: string, accountId: string, date: string, amount: string) {
  const [row] = await db
    .insert(financeTransactions)
    .values({
      userId,
      accountId,
      transactionDate: date,
      postedDate: date,
      description: `ROW ${amount}`,
      amount,
    })
    .returning({ id: financeTransactions.id });
  return row.id;
}

/** A seeded account whose register then gains a $12.34 row dated before the start month. */
async function driftedUser() {
  const userId = await makeUser();
  const accountId = await addAccount(userId);
  await addTx(userId, accountId, "2026-07-01", "50.00");
  await seedBudget(userId, { preset: "minimal", startMonth: MONTH, todayKey: TODAY });
  const lateRowId = await addTx(userId, accountId, "2026-06-15", "12.34");
  return { userId, accountId, lateRowId };
}

/** A checkpoint recording each account's mismatch, and their sum as the total. */
function checkpointWithMismatch(
  byAccount: Record<string, number>,
): FinanceMoneyCheckpoint {
  return {
    accounts: [],
    selectedPendingCents: 0,
    accountPoolCents: 0,
    budgets: [
      {
        month: MONTH,
        readyToAssignCents: 0,
        accountPoolCents: 0,
        mismatchTotalCents: Object.values(byAccount).reduce((sum, c) => sum + c, 0),
        mismatchByAccountCents: byAccount,
        uncategorizedCount: 0,
        uncategorizedActivityCents: 0,
        envelopes: [],
      },
    ],
  };
}

async function clues(userId: string) {
  const mismatch = await loadBudgetMismatch(userId, MONTH);
  return { mismatch, clues: await loadMismatchClues(userId, MONTH, mismatch, []) };
}

describeDb("loadMismatchClues", () => {
  it("shows the mismatch's terms and the pre-start row that accounts for it", async () => {
    const { userId, accountId, lateRowId } = await driftedUser();
    // A same-size row since start is the sibling of a missing row, not this gap's cause.
    await addTx(userId, accountId, "2026-08-10", "12.34");

    const result = await clues(userId);
    const account = result.mismatch.accounts[0];
    expect(account?.mismatchCents).toBe(1_234);
    expect(
      (account?.workingCents ?? 0) -
        (account?.openingCents ?? 0) -
        (account?.sinceStartCents ?? 0),
    ).toBe(1_234);
    expect(result.clues?.candidatesByAccount[accountId]).toEqual([
      expect.objectContaining({
        transactionId: lateRowId,
        amountCents: 1_234,
        reading: "dated-before-start",
      }),
    ]);
  });

  it("finds the explaining row behind more same-size rows than the window holds", async () => {
    const { userId, accountId, lateRowId } = await driftedUser();
    // Newer rows of the gap's size, all since start: on a ledger-summed account each is in
    // both terms and cancels. Enough of them filled the old shared newest-first window and
    // left the drawer saying no row matched.
    for (let day = 1; day <= 25; day++) {
      await addTx(
        userId,
        accountId,
        `2026-08-${String(day).padStart(2, "0")}`,
        "12.34",
      );
    }

    const result = await clues(userId);
    expect(result.mismatch.accounts[0]?.mismatchCents).toBe(1_234);
    expect(result.clues?.candidatesByAccount[accountId]).toEqual([
      expect.objectContaining({
        transactionId: lateRowId,
        reading: "dated-before-start",
      }),
    ]);
  });

  it("counts a statement account's rows only after the statement closed", async () => {
    const userId = await makeUser();
    const accountId = await addAccount(userId);
    await addTx(userId, accountId, "2026-07-01", "50.00");
    await db.insert(financeStatements).values({
      userId,
      accountId,
      periodStart: "2026-07-01",
      periodEnd: "2026-07-20",
      openingBalance: "0.00",
      closingBalance: "50.00",
    });
    await seedBudget(userId, { preset: "minimal", startMonth: MONTH, todayKey: TODAY });
    // Inside the closed statement: not in the balance, so not a cause — and selecting it
    // would trip candidateRows' check that the SQL and TypeScript rules agree.
    await addTx(userId, accountId, "2026-07-10", "12.34");
    // After the close, before start: in the balance, and the cause.
    const lateRowId = await addTx(userId, accountId, "2026-07-25", "12.34");

    const result = await clues(userId);
    expect(result.mismatch.accounts[0]?.mismatchCents).toBe(1_234);
    expect(result.clues?.candidatesByAccount[accountId]).toEqual([
      expect.objectContaining({
        transactionId: lateRowId,
        reading: "dated-before-start",
      }),
    ]);
  });

  it("does not offer an old row for a gap in a live bank balance", async () => {
    const userId = await makeUser();
    const accountId = await addAccount(userId);
    await db
      .update(financeAccounts)
      .set({ balanceCents: -5_000, balanceAsOf: new Date("2026-08-21T12:00:00Z") })
      .where(eq(financeAccounts.id, accountId));
    await addTx(userId, accountId, "2022-10-15", "-19.04");
    await seedBudget(userId, { preset: "minimal", startMonth: MONTH, todayKey: TODAY });
    // The bank's figure drops by $19.04 with nothing new in the register.
    await db
      .update(financeAccounts)
      .set({ balanceCents: -5_000 - 1_904 })
      .where(eq(financeAccounts.id, accountId));

    const result = await clues(userId);
    expect(result.mismatch.accounts[0]?.mismatchCents).toBe(-1_904);
    // The 2022 row is the gap's size, but the bank's balance never contained it.
    expect(result.clues?.candidatesByAccount[accountId]).toEqual([]);
  });

  it("reports the newest audited write that moved this account's mismatch", async () => {
    const { userId, accountId } = await driftedUser();
    const other = crypto.randomUUID();
    await writeFinanceAuditEvent(db, userId, {
      kind: "finance_import",
      origin: "test",
      occurredAt: new Date("2026-08-20T12:00:00Z"),
      summary: "Older import",
      beforeCheckpoint: checkpointWithMismatch({ [accountId]: 0, [other]: 0 }),
      afterCheckpoint: checkpointWithMismatch({ [accountId]: 500, [other]: 0 }),
    });
    const { eventId } = await writeFinanceAuditEvent(db, userId, {
      kind: "finance_import",
      origin: "test",
      occurredAt: new Date("2026-08-21T12:00:00Z"),
      summary: "Imported June",
      beforeCheckpoint: checkpointWithMismatch({ [accountId]: 500, [other]: 0 }),
      afterCheckpoint: checkpointWithMismatch({ [accountId]: 1_234, [other]: 0 }),
    });
    // Newer, and it moved the total — but by settling another account's gap. Naming it
    // here is what sent a card's gap to a different bank's sync.
    await writeFinanceAuditEvent(db, userId, {
      kind: "finance_import",
      origin: "test",
      occurredAt: new Date("2026-08-21T18:00:00Z"),
      summary: "Synced the other account",
      beforeCheckpoint: checkpointWithMismatch({ [accountId]: 1_234, [other]: 9_900 }),
      afterCheckpoint: checkpointWithMismatch({ [accountId]: 1_234, [other]: 0 }),
    });
    // Newer, but it left every mismatch where it was.
    await writeFinanceAuditEvent(db, userId, {
      kind: "budget_assignment",
      origin: "test",
      occurredAt: new Date("2026-08-22T12:00:00Z"),
      summary: "Assigned",
      beforeCheckpoint: checkpointWithMismatch({ [accountId]: 1_234 }),
      afterCheckpoint: checkpointWithMismatch({ [accountId]: 1_234 }),
    });

    const { clues: result } = await clues(userId);
    expect(result?.lastChangeByAccount[accountId]).toMatchObject({
      eventId,
      summary: "Imported June",
      beforeCents: 500,
      afterCents: 1_234,
    });
  });

  it("reads nothing when every account matches", async () => {
    const userId = await makeUser();
    const accountId = await addAccount(userId);
    await addTx(userId, accountId, "2026-07-01", "50.00");
    await seedBudget(userId, { preset: "minimal", startMonth: MONTH, todayKey: TODAY });

    expect((await clues(userId)).clues).toBeNull();
  });

  it("never shows a second user's rows or audit history", async () => {
    const { userId: ownerId, accountId } = await driftedUser();
    const intruder = await driftedUser();
    await writeFinanceAuditEvent(db, intruder.userId, {
      kind: "finance_import",
      origin: "test",
      summary: "Intruder's import",
      // Keyed by the owner's account, so only the user scope keeps it out.
      beforeCheckpoint: checkpointWithMismatch({ [accountId]: 0 }),
      afterCheckpoint: checkpointWithMismatch({ [accountId]: 1_234 }),
    });

    // The owner's mismatch, asked for under the intruder's id, finds nothing of the owner's.
    const ownerMismatch = await loadBudgetMismatch(ownerId, MONTH);
    const asIntruder = await loadMismatchClues(
      intruder.userId,
      MONTH,
      ownerMismatch,
      [],
    );
    expect(asIntruder?.candidatesByAccount[accountId]).toEqual([]);

    const { clues: ownerClues } = await clues(ownerId);
    expect(ownerClues?.lastChangeByAccount).toEqual({});
    expect(
      ownerClues?.candidatesByAccount[accountId]?.map((row) => row.transactionId),
    ).not.toContain(intruder.lateRowId);
  });
});

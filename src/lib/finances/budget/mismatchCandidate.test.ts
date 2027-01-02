import { describe, expect, it } from "vitest";
import type { HeadlineBasis } from "../headlineBasis";
import { candidateReading } from "./mismatchCandidate";

const START = "2026-09-01";
const LIVE: HeadlineBasis = { kind: "live" };
const LEDGER: HeadlineBasis = { kind: "ledger" };

function posted(transactionDate: string, amountCents: number) {
  return { transactionDate, amountCents, pending: false };
}

describe("candidateReading", () => {
  // The bank is $19.04 lower than the register expects (mismatch −1904).
  it("names a register row since start that the bank does not count", () => {
    // A +$19.04 refund the bank never made would leave the register $19.04 high.
    expect(candidateReading(-1_904, START, LIVE, posted("2026-11-20", 1_904))).toBe(
      "extra-since-start",
    );
  });

  it("names a duplicate charge when the bank is higher than the register", () => {
    // A charge entered twice leaves the register $19.04 low, so the bank reads +1904 over it.
    expect(candidateReading(1_904, START, LIVE, posted("2026-11-20", -1_904))).toBe(
      "extra-since-start",
    );
  });

  it("names a row dated before start on a ledger-summed account", () => {
    // In the ledger balance, but walked out of "rows since start" by its date.
    expect(candidateReading(-1_904, START, LEDGER, posted("2026-08-31", -1_904))).toBe(
      "dated-before-start",
    );
  });

  it("does not blame an old row for a gap in a balance the bank reported", () => {
    // The live-fed card whose 2022 taxi fare was offered as the cause of a November gap:
    // the bank's figure does not contain register rows, so an old row cannot move it.
    expect(
      candidateReading(-1_904, START, LIVE, posted("2022-10-15", -1_904)),
    ).toBeNull();
  });

  it("counts a statement-anchored row only after the statement closed", () => {
    const basis: HeadlineBasis = { kind: "statement", periodEnd: "2026-08-15" };
    // After the close: in the balance, before start — a late import.
    expect(candidateReading(-1_904, START, basis, posted("2026-08-20", -1_904))).toBe(
      "dated-before-start",
    );
    // Inside the closed statement: the close already fixed that figure.
    expect(
      candidateReading(-1_904, START, basis, posted("2026-08-10", -1_904)),
    ).toBeNull();
  });

  it("does not offer a row the working balance already counts on both sides", () => {
    // A hold on a live card is added to the bank's figure and is a row since start: it cancels.
    expect(
      candidateReading(-1_904, START, LIVE, {
        transactionDate: "2026-11-20",
        amountCents: 1_904,
        pending: true,
      }),
    ).toBeNull();
    // Any row since start on a ledger-summed account is likewise in both terms.
    expect(
      candidateReading(-1_904, START, LEDGER, posted("2026-11-20", 1_904)),
    ).toBeNull();
  });

  it("does not offer the copy of what is missing as its cause", () => {
    // The bank has a −$19.04 charge the register lacks; a −$19.04 row already in the
    // register since start is the sibling, not the culprit.
    expect(
      candidateReading(-1_904, START, LIVE, posted("2026-11-20", -1_904)),
    ).toBeNull();
    expect(
      candidateReading(-1_904, START, LEDGER, posted("2026-08-31", 1_904)),
    ).toBeNull();
  });

  it("treats the first of the start month as since start", () => {
    expect(candidateReading(-500, START, LIVE, posted(START, 500))).toBe(
      "extra-since-start",
    );
  });

  it("finds nothing for an account that matches", () => {
    expect(candidateReading(0, START, LIVE, posted(START, 0))).toBeNull();
  });
});

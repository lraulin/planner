import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db } from "@/db";
import { nodes } from "@/db/schema";
import { eq } from "drizzle-orm";
import { fromDateKey } from "@/lib/schedule/geometry";
import { describeWithDatabase } from "@/lib/testing/database";
import { testUsers } from "@/lib/testing/users";
import { AgentError } from "./errors";
import { dispatchAgentTool } from "./tools";

/**
 * Regenerating tasks with a weekday pattern. `update_node` used to fail with a bare
 * "Internal error" when `task.recurrenceMode` was set to "regenerate" on a task whose
 * pattern was `weekday` or `by_weekday`, because a check constraint refused the row.
 */
const describeDb = await describeWithDatabase("regenerate with weekday patterns");
const makeUser = testUsers("regen-patterns");

type TaskView = {
  node: {
    id: string;
    state: string;
    deferredDate: string | null;
    targetStartDate: string | null;
    task: {
      recurrenceMode: string;
      recurrencePattern: string;
      recurrenceByWeekday: number[] | null;
    };
  };
};

/** The local calendar day of a stored UTC-noon date, as `YYYY-MM-DD`. */
function storedDay(value: string | null): string | null {
  return value === null ? null : value.slice(0, 10);
}

function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The first day strictly after `from` whose weekday is Monday–Friday. */
function nextWeekdayAfter(from: Date): string {
  const d = new Date(from);
  do {
    d.setDate(d.getDate() + 1);
  } while (d.getDay() === 0 || d.getDay() === 6);
  return localDay(d);
}

describeDb("regenerate with weekday patterns", () => {
  let userId: string;
  let otherId: string;

  beforeEach(async () => {
    userId = await makeUser();
    otherId = await makeUser();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function createTask(task: Record<string, unknown>): Promise<string> {
    const created = (await dispatchAgentTool(
      "create_node",
      { type: "task", name: "Daily checklist", task },
      userId,
    )) as TaskView;
    return created.node.id;
  }

  async function getTask(id: string): Promise<TaskView["node"]> {
    return ((await dispatchAgentTool("get_node", { id }, userId)) as TaskView).node;
  }

  const dailyWeekday = { recurrenceFrequency: "daily", recurrencePattern: "weekday" };
  const weeklyMonFri = {
    recurrenceFrequency: "weekly",
    recurrencePattern: "by_weekday",
    recurrenceByWeekday: [1, 2, 3, 4, 5],
  };

  it("sets regenerate on a daily weekday task, keeping the pattern", async () => {
    const id = await createTask(dailyWeekday);

    await dispatchAgentTool(
      "update_node",
      { id, task: { recurrenceMode: "regenerate" } },
      userId,
    );

    const node = await getTask(id);
    expect(node.task.recurrenceMode).toBe("regenerate");
    expect(node.task.recurrencePattern).toBe("weekday");
  });

  it("sets regenerate on a weekly Mon–Fri task, with only the mode or the full rule", async () => {
    const id = await createTask(weeklyMonFri);

    await dispatchAgentTool(
      "update_node",
      { id, task: { recurrenceMode: "regenerate" } },
      userId,
    );
    let node = await getTask(id);
    expect(node.task.recurrenceMode).toBe("regenerate");
    expect(node.task.recurrencePattern).toBe("by_weekday");
    expect(node.task.recurrenceByWeekday).toEqual([1, 2, 3, 4, 5]);

    await dispatchAgentTool(
      "update_node",
      { id, task: { recurrenceMode: "scheduled" } },
      userId,
    );
    await dispatchAgentTool(
      "update_node",
      {
        id,
        task: {
          recurrenceFrequency: "weekly",
          recurrenceInterval: 1,
          recurrenceMode: "regenerate",
          recurrencePattern: "by_weekday",
          recurrenceByWeekday: [1, 2, 3, 4, 5],
        },
      },
      userId,
    );
    node = await getTask(id);
    expect(node.task.recurrenceMode).toBe("regenerate");
    expect(node.task.recurrencePattern).toBe("by_weekday");
  });

  it("creates a regenerating weekday task in one call", async () => {
    const id = await createTask({ ...dailyWeekday, recurrenceMode: "regenerate" });
    const node = await getTask(id);
    expect(node.task.recurrenceMode).toBe("regenerate");
    expect(node.task.recurrencePattern).toBe("weekday");
  });

  it("does not let another user switch the mode", async () => {
    const id = await createTask(dailyWeekday);

    await expect(
      dispatchAgentTool(
        "update_node",
        { id, task: { recurrenceMode: "regenerate" } },
        otherId,
      ),
    ).rejects.toBeInstanceOf(AgentError);

    expect((await getTask(id)).task.recurrenceMode).toBe("scheduled");
  });

  it("brings a regenerating weekday task back on the next weekday after completion", async () => {
    for (const rule of [dailyWeekday, weeklyMonFri]) {
      const id = await createTask({ ...rule, recurrenceMode: "regenerate" });
      await dispatchAgentTool("update_node", { id, state: "completed" }, userId);

      const node = await getTask(id);
      expect(node.state).toBe("postponed");
      expect(storedDay(node.deferredDate)).toBe(nextWeekdayAfter(new Date()));
    }
  });

  it("brings a Friday completion back on Monday", async () => {
    // Midday Friday 2026-12-18 in every zone the suite runs in.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-18T17:00:00Z"));

    for (const rule of [dailyWeekday, weeklyMonFri]) {
      const id = await createTask({ ...rule, recurrenceMode: "regenerate" });
      await dispatchAgentTool("update_node", { id, state: "completed" }, userId);

      expect(storedDay((await getTask(id)).deferredDate)).toBe("2026-12-21");
    }
  });

  it("clears a backlog of several missed occurrences with one completion", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Wednesday 2026-12-16.
    vi.setSystemTime(new Date("2026-12-16T17:00:00Z"));

    for (const rule of [dailyWeekday, weeklyMonFri]) {
      const id = await createTask({ ...rule, recurrenceMode: "regenerate" });
      // Due three weeks ago and never done since.
      await db
        .update(nodes)
        .set({
          deferredDate: fromDateKey("2026-11-25"),
          targetStartDate: fromDateKey("2026-11-25"),
        })
        .where(eq(nodes.id, id));

      await dispatchAgentTool("update_node", { id, state: "completed" }, userId);

      const node = await getTask(id);
      expect(node.state).toBe("postponed");
      // Not the next weekday after the missed date: the next one after today.
      expect(storedDay(node.deferredDate)).toBe("2026-12-17");
    }
  });

  it("still steps a regenerating interval task by its interval", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-18T17:00:00Z"));
    const id = await createTask({
      recurrenceFrequency: "daily",
      recurrenceInterval: 1,
      recurrenceMode: "regenerate",
    });

    await dispatchAgentTool("update_node", { id, state: "completed" }, userId);

    // Saturday: an interval regeneration does not skip the weekend.
    expect(storedDay((await getTask(id)).deferredDate)).toBe("2026-12-19");
  });

  it("answers bad recurrence input with a validation error, not an internal error", async () => {
    const id = await createTask(dailyWeekday);

    await expect(
      dispatchAgentTool(
        "update_node",
        { id, task: { recurrenceMode: "sometimes" } },
        userId,
      ),
    ).rejects.toMatchObject({ code: "validation" });

    // "Every 2 weekdays" is refused by the database; the refusal must say why.
    const refused = dispatchAgentTool(
      "update_node",
      { id, task: { recurrenceInterval: 2 } },
      userId,
    );
    await expect(refused).rejects.toMatchObject({ code: "validation" });
    await expect(refused).rejects.toThrow(/recurrenceInterval must be 1/);

    await expect(
      dispatchAgentTool(
        "update_node",
        {
          id,
          task: {
            recurrenceFrequency: "monthly",
            recurrencePattern: "by_ordinal",
            recurrenceOrdinal: 5,
            recurrenceWeekday: 1,
          },
        },
        userId,
      ),
    ).rejects.toMatchObject({ code: "validation" });
  });
});

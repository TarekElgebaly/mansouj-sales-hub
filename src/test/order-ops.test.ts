import { describe, expect, it } from "vitest";
import {
  attemptDay,
  matchesConfirmFilter,
  sortQueue,
  swipeDirection,
  type QueueRow,
} from "@/lib/order-ops";

const row = (o: Partial<QueueRow>): QueueRow =>
  ({
    order_id: "x",
    order_number: "#1",
    attempts: 0,
    attempts_today: 0,
    max_attempts: 12,
    attempts_per_day: 3,
    remaining_attempts: 12,
    needs_cancel_decision: false,
    in_confirmation: true,
    in_shipping: false,
    next_contact_at: null,
    last_outcome: null,
    assigned_to: null,
    ...o,
  }) as QueueRow;

describe("order ops rules", () => {
  it("attempt numbers map to three calls a day over four days", () => {
    expect([1, 3, 4, 7, 9, 10, 12].map((n) => attemptDay(n, 3))).toEqual([1, 1, 2, 3, 3, 4, 4]);
  });

  it("confirmation filters", () => {
    const now = new Date("2026-12-08T10:00:00Z");
    const due = row({ next_contact_at: "2026-12-08T09:00:00Z" });
    const later = row({ next_contact_at: "2026-12-08T12:00:00Z", attempts_today: 3, attempts: 3 });
    const maxed = row({ attempts: 12 });
    expect(matchesConfirmFilter(due, "due", null, now)).toBe(true);
    expect(matchesConfirmFilter(later, "due", null, now)).toBe(false);
    expect(matchesConfirmFilter(later, "not_today", null, now)).toBe(false);
    expect(matchesConfirmFilter(maxed, "max", null, now)).toBe(true);
    expect(
      matchesConfirmFilter(row({ next_contact_at: "2026-12-06T09:00:00Z" }), "overdue", null, now),
    ).toBe(true);
    expect(matchesConfirmFilter(due, "overdue", null, now)).toBe(false);
    expect(matchesConfirmFilter(row({ assigned_to: "u1" }), "mine", "u1", now)).toBe(true);
    expect(matchesConfirmFilter(row({ assigned_to: "u1" }), "unassigned", "u1", now)).toBe(false);
  });

  it("needs-decision orders come first, then the earliest due", () => {
    const a = row({ order_id: "a", next_contact_at: "2026-12-08T12:00:00Z" });
    const b = row({ order_id: "b", next_contact_at: "2026-12-08T09:00:00Z" });
    const c = row({ order_id: "c", needs_cancel_decision: true });
    expect([a, b, c].sort(sortQueue).map((r) => r.order_id)).toEqual(["c", "b", "a"]);
  });

  it("swipe: deliberate horizontal moves only, never from the screen edge", () => {
    const w = 390;
    expect(swipeDirection({ x: 300, y: 400 }, { x: 150, y: 410 }, w)).toBe(1); // left → next
    expect(swipeDirection({ x: 100, y: 400 }, { x: 250, y: 395 }, w)).toBe(-1); // right → previous
    expect(swipeDirection({ x: 300, y: 400 }, { x: 240, y: 400 }, w)).toBe(0); // too short
    expect(swipeDirection({ x: 300, y: 200 }, { x: 180, y: 500 }, w)).toBe(0); // vertical scroll
    expect(swipeDirection({ x: 10, y: 400 }, { x: 200, y: 400 }, w)).toBe(0); // iOS back gesture edge
  });
});

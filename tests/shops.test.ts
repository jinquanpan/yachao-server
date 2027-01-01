import { expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { shopScope } from "../src/shops.js";
import { visibleOrders } from "../src/orders/visibility.js";
import { db } from "../src/db.js";

vi.mock("../src/db.js", () => ({ db: { query: vi.fn() } }));

it.each([
  [undefined, "1"], ["2", "2"], ["9", null]
])("checks requested shop %s against memberships", async (header, expected) => {
  vi.mocked(db.query).mockResolvedValueOnce([[{id:1}, {id:2}], []] as never);
  const req = { user: { id: "7" }, get: () => header } as unknown as Request;
  const next = vi.fn();
  const result = shopScope(req, {} as Response, next);
  if (expected) {
    await result;
    expect(req.shopId).toBe(expected);
    expect(next).toHaveBeenCalledOnce();
  } else {
    await expect(result).rejects.toMatchObject({ code: "SHOP_DENIED" });
    expect(next).not.toHaveBeenCalled();
  }
});

it.each([true,false])("restricts the full order visibility predicate to one shop (admin %s)", admin => {
  const { sql, values } = visibleOrders("15", admin, "3");
  expect(sql).toContain("WHERE o.shop_id = ? AND (");
  expect(values[3]).toBe("3");
  expect(sql.match(/\?/g)?.length).toBe(values.length);
});

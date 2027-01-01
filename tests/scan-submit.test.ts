import { expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { scanRouter } from "../src/scan/router.js";

const connection = vi.hoisted(() => ({ query: vi.fn(), execute: vi.fn() }));
vi.mock("../src/lib/transaction.js", () => ({
  transaction: (work: (db: typeof connection) => Promise<unknown>) => work(connection)
}));
vi.mock("../src/auth/middleware.js", () => ({
  userAuth: (_req: unknown, _res: unknown, next: () => void) => next()
}));

it.each(["user", "super_admin"] as const)("publishes only for authenticated admin: %s", async role => {
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.user = { id: "12", session_id: "1", token_hash: "", role };
    next();
  }, scanRouter);
  const input = { barcode: "6921294398434", category_id: "2", name: "茶", spec: "500ml", price: "3.00", stock: 17, role: "super_admin" };
  connection.execute.mockReset().mockResolvedValue([{ insertId: 3 }]);
  connection.query.mockReset();
  if (role === "super_admin") {
    connection.query.mockResolvedValueOnce([[{ ...input, status: "pending" }]]).mockResolvedValueOnce([[]]);
  }
  connection.query.mockResolvedValueOnce([[{ ...input, id: 3 }]]);
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise(resolve => server.once("listening", () => resolve(true)));
    const result = await fetch("http://127.0.0.1:" + (server.address() as AddressInfo).port + "/products", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input)
    });
    expect(result.status).toBe(201);
    expect(connection.execute.mock.calls[0][0]).toContain("'pending'");
    expect(connection.execute.mock.calls[0][1][2]).toBe("500ml");
    if (role === "user") expect(connection.execute).toHaveBeenCalledTimes(1);
    else {
      expect(connection.execute.mock.calls[1][0]).toContain("INSERT INTO products");
      expect(connection.execute.mock.calls[1][1][4]).toBe(17);
      expect(connection.execute.mock.calls[1][1][6]).toBe("500ml");
      expect(connection.execute.mock.calls[2][1]).toEqual(["12", "3"]);
    }
  } finally {
    server.close();
  }
});

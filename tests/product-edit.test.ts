import { expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import { catalogRouter } from "../src/catalog/router.js";

const conn = vi.hoisted(() => ({ query: vi.fn(), execute: vi.fn() }));
vi.mock("../src/lib/transaction.js", () => ({
  transaction: (work: (db: typeof conn) => Promise<unknown>) => work(conn)
}));
vi.mock("../src/auth/middleware.js", () => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return { userAuth: pass, optionalUserAuth: pass };
});
vi.mock("../src/db.js", () => ({ db: {} }));

it.each([
  ["user", 0, 403], ["super_admin", 2, 409], ["super_admin", 0, 200]
] as const)("edit as %s with stock %i", async (role, stock, status) => {
  conn.execute.mockReset();
  conn.query.mockReset().mockResolvedValueOnce([[{stock}]]).mockResolvedValueOnce([[]]).mockResolvedValueOnce([[{id:3}]]);
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    req.user = {id:"12", session_id:"1", token_hash:"", role};
    next();
  }, catalogRouter);
  app.use(((err, _req, res, _next) => res.sendStatus(err.statusCode ?? 500)) as express.ErrorRequestHandler);
  const server = app.listen(0, "127.0.0.1");
  try {
    await new Promise(resolve => server.once("listening", () => resolve(true)));
    const response = await fetch("http://127.0.0.1:" + (server.address() as AddressInfo).port + "/products/1", {
      method:"PATCH", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({ name:"茶", spec:"大号", price:"3.00", category_id:"3", stock:10, expected_stock:0 })
    });
    expect(response.status).toBe(status);
    if (status !== 200) expect(conn.execute).not.toHaveBeenCalled();
    else {
      expect(conn.execute.mock.calls[0][1]).toEqual(["茶","3.00",3,null,10,true,"大号","1"]);
      expect(conn.execute.mock.calls[1][1]).toEqual(["1","in",10,10,"product-edit","12"]);
    }
  } finally { server.close(); }
});

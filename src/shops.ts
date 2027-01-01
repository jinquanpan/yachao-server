import type { RequestHandler } from "express";
import { db } from "./db.js";
import { AppError } from "./errors.js";
import type { DbRow } from "./domain/types.js";
import { requireUserId } from "./lib/http.js";

async function memberships(userId: string) {
  const [rows] = await db.query<DbRow[]>(`SELECT s.id, s.name FROM user_shops m
    JOIN shops s ON s.id=m.shop_id WHERE m.user_id=? AND s.enabled=1 ORDER BY s.id`, [userId]);
  return rows.map(row => ({ id: String(row.id), name: String(row.name) }));
}

export const listShops: RequestHandler = async (req, res) => {
  res.json({ data: await memberships(requireUserId(req)) });
};

export const shopScope: RequestHandler = async (req, _res, next) => {
  const shops = await memberships(requireUserId(req));
  const id = req.get("X-Shop-Id") ?? shops[0]?.id;
  if (!id || !shops.some(shop => shop.id === id)) {
    throw new AppError(403, "SHOP_DENIED", "当前账号未获该店铺授权，请联系管理员");
  }
  req.shopId = id;
  next();
};

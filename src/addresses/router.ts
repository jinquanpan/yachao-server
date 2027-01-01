import { Router } from "express";
import type { ResultSetHeader } from "mysql2";
import { z } from "zod";
import { userAuth } from "../auth/middleware.js";
import { db } from "../db.js";
import type { DbRow } from "../domain/types.js";
import { AppError } from "../errors.js";
import { parse, positiveId, requireUserId, routeParam } from "../lib/http.js";
import { transaction } from "../lib/transaction.js";

const router = Router();
router.use(userAuth);
const coordinates = z.string().max(32).regex(/^-?\d{1,3}(\.\d+)?,-?\d{1,2}(\.\d+)?$/);
router.get("/places", async (req, res) => {
  const response = req.query.location !== undefined
    ? await amap("place/around", { location: parse(coordinates, req.query.location), radius: "1000", sortrule: "distance", offset: "20" })
    : await amap("place/text", { keywords: parse(z.string().trim().min(1).max(80), req.query.keywords), offset: "15" });
  const result = await response.json();
  if (result.status !== "1" || !Array.isArray(result.pois))
    throw new AppError(502, "AMAP_SEARCH", "地点搜索失败，请稍后重试");
  const value = (s: unknown) => typeof s === "string" ? s : "";
  res.json({ data: result.pois.map((p: Record<string, unknown>) => ({
    name: value(p.name), province: value(p.pname), city: value(p.cityname) || value(p.pname),
    district: value(p.adname) || value(p.cityname), street: value(p.address), location: value(p.location)
  })) });
});

router.get("/map", async (req, res) => {
  const location = parse(coordinates, req.query.location);
  const params: Record<string, string> = { location, zoom: "16", size: "640*380" };
  if (req.query.marker !== "0") params.markers = "large,0x173BF6,A:" + location;
  const response = await amap("staticmap", params);
  if (!response.headers.get("content-type")?.startsWith("image/png"))
    throw new AppError(502, "AMAP_IMAGE", "地图暂不可用");
  res.json({ data: "data:image/png;base64," + Buffer.from(await response.arrayBuffer()).toString("base64") });
});

async function amap(path: string, params: Record<string, string>) {
  const key = process.env.AMAP_WEB_KEY;
  if (!key) throw new AppError(503, "AMAP_CONFIG", "地图服务尚未配置");
  try {
    const query = new URLSearchParams({ ...params, key });
    const response = await fetch("https://restapi.amap.com/v3/" + path + "?" + query, {
      signal: AbortSignal.timeout(7000), redirect: "error"
    });
    if (response.ok) return response;
  } catch {
    // Do not propagate upstream URLs containing the service key.
  }
  throw new AppError(502, "AMAP_UNAVAILABLE", "地图服务暂不可用");
}
const publicAddress = (row: DbRow) => ({ ...row, id: String(row.id), user_id: undefined, is_default: Boolean(row.is_default) });
const addressFields = {
  consignee: z.string().trim().min(1).max(32), phone: z.string().regex(/^1\d{10}$/),
  province: z.string().trim().min(1).max(32), city: z.string().trim().min(1).max(32), district: z.string().trim().min(1).max(32),
  detail: z.string().trim().min(1).max(255), tag: z.string().trim().max(16).nullable().optional(), is_default: z.boolean().optional()
};

router.get("/", async (req, res) => {
  const [rows] = await db.query<DbRow[]>("SELECT * FROM addresses WHERE user_id = ? ORDER BY is_default DESC, id DESC", [requireUserId(req)]);
  res.json({ data: rows.map(publicAddress) });
});

router.post("/", async (req, res) => {
  const input = parse(z.object(addressFields), req.body);
  const userId = requireUserId(req);
  const id = await transaction(async (connection) => {
    await connection.query("SELECT id FROM users WHERE id = ? FOR UPDATE", [userId]);
    const [counts] = await connection.query<DbRow[]>("SELECT COUNT(*) AS total FROM addresses WHERE user_id = ?", [userId]);
    const makeDefault = Number(counts[0]?.total ?? 0) === 0 || input.is_default === true;
    if (makeDefault) await connection.execute("UPDATE addresses SET is_default = 0 WHERE user_id = ?", [userId]);
    const columns = ["user_id", "consignee", "phone", "province", "city", "district", "detail", "tag", "is_default"];
    const [result] = await connection.execute<ResultSetHeader>(`INSERT INTO addresses (${columns.join(",")}) VALUES (?,?,?,?,?,?,?,?,?)`, [userId, input.consignee, input.phone, input.province, input.city, input.district, input.detail, input.tag ?? null, makeDefault ? 1 : 0]);
    return String(result.insertId);
  });
  const [rows] = await db.query<DbRow[]>("SELECT * FROM addresses WHERE id = ?", [id]);
  res.status(201).json({ data: publicAddress(rows[0] as DbRow) });
});

router.patch("/:id", async (req, res) => {
  const input = parse(z.object(addressFields).partial().refine((value) => Object.keys(value).length > 0), req.body);
  const id = positiveId(routeParam(req.params.id));
  const userId = requireUserId(req);
  await transaction(async (connection) => {
    const [rows] = await connection.query<DbRow[]>("SELECT * FROM addresses WHERE id = ? AND user_id = ? FOR UPDATE", [id, userId]);
    if (!rows[0]) throw new AppError(404, "ADDRESS_NOT_FOUND", "地址不存在");
    if (input.is_default === true) await connection.execute("UPDATE addresses SET is_default = 0 WHERE user_id = ?", [userId]);
    const entries = Object.entries(input).map(([key, value]) => [key, key === "is_default" ? (value ? 1 : 0) : value] as const);
    await connection.execute(`UPDATE addresses SET ${entries.map(([key]) => `\`${key}\` = ?`).join(",")} WHERE id = ? AND user_id = ?`, [...entries.map(([, value]) => value), id, userId]);
  });
  const [rows] = await db.query<DbRow[]>("SELECT * FROM addresses WHERE id = ? AND user_id = ?", [id, userId]);
  res.json({ data: publicAddress(rows[0] as DbRow) });
});

router.put("/:id/default", async (req, res) => {
  const id = positiveId(routeParam(req.params.id));
  const userId = requireUserId(req);
  await transaction(async (connection) => {
    await connection.query("SELECT id FROM users WHERE id = ? FOR UPDATE", [userId]);
    const [rows] = await connection.query<DbRow[]>("SELECT id FROM addresses WHERE id = ? AND user_id = ? FOR UPDATE", [id, userId]);
    if (!rows[0]) throw new AppError(404, "ADDRESS_NOT_FOUND", "地址不存在");
    await connection.execute("UPDATE addresses SET is_default = (id = ?) WHERE user_id = ?", [id, userId]);
  });
  res.json({ data: { id, is_default: true } });
});

router.delete("/:id", async (req, res) => {
  const id = positiveId(routeParam(req.params.id));
  const userId = requireUserId(req);
  await transaction(async (connection) => {
    await connection.query("SELECT id FROM users WHERE id = ? FOR UPDATE", [userId]);
    const [rows] = await connection.query<DbRow[]>("SELECT is_default FROM addresses WHERE id = ? AND user_id = ? FOR UPDATE", [id, userId]);
    if (!rows[0]) throw new AppError(404, "ADDRESS_NOT_FOUND", "地址不存在");
    await connection.execute("DELETE FROM addresses WHERE id = ? AND user_id = ?", [id, userId]);
    if (Boolean(rows[0].is_default)) {
      const [next] = await connection.query<DbRow[]>("SELECT id FROM addresses WHERE user_id = ? ORDER BY id DESC LIMIT 1 FOR UPDATE", [userId]);
      if (next[0]) await connection.execute("UPDATE addresses SET is_default = 1 WHERE id = ?", [next[0].id]);
    }
  });
  res.status(204).send();
});

export const addressesRouter = router;

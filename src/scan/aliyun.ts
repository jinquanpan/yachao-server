import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileTypeFromBuffer } from "file-type";
import { parse } from "node-html-parser";
import { config } from "../config.js";
import { db } from "../db.js";
import { AppError } from "../errors.js";
import { normalizeGtin } from "../gds/service.js";
import type { DbRow } from "../domain/types.js";

const field = z.string().trim().nullish().catch(null);
const schema = z.object({
  code: z.string().trim().regex(/^\d{13,14}$/),
  goodsName: z.string().trim().min(1),
  trademark: field, spec: field, gpcType: field, goodsType: field, manuName: field,
  img: field, imgList: z.array(z.string()).catch([])
});

export function parseBarcode(raw: unknown, gtin: string) {
  const result = z.object({ code: z.union([z.number(), z.string()]), data: z.unknown() }).safeParse(raw);
  if (!result.success || Number(result.data.code) !== 200)
    throw new AppError(502, "BARCODE_PROVIDER_ERROR", "条码服务未返回成功结果");
  if (result.data.data === null) return null;
  const row = schema.safeParse(result.data.data);
  if (!row.success || normalizeGtin(row.data.code) !== gtin)
    throw new AppError(502, "BARCODE_INVALID", "商品信息不完整或条码不匹配");
  const p = row.data;
  const picture = [p.img, ...p.imgList].find(url => url && /^https?:\/\//i.test(url) && url.length <= 255 && URL.canParse(url));
  return {
    gtin, productFullName: p.goodsName, picture_filename: picture || null,
    brandcn: p.trademark || null, specification: p.spec || null,
    gpcname: p.gpcType || p.goodsType || null, firm_name: p.manuName || null, price: null
  };
}

export async function retailPrice(gtin: string): Promise<number | null> {
  const url = new URL("https://shop.taotaoshi.cn/index.php");
  url.search = new URLSearchParams({
    keyword: gtin.replace(/^0(?=\d{13}$)/, ""), g: "Mall", m: "index", a: "searchpro", sq: "12"
  }).toString();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: "error" });
    if (!response.ok) return null;
    const node = parse(await response.text()).querySelector(".tts-sp-price > .old-price");
    const value = node?.text.trim().replace(/^[¥￥]\s*/, "");
    if (value && /^\d{1,8}(?:\.\d{1,2})?$/.test(value) && Number(value) > 0) return Number(value);
  } catch { /* Price lookup is optional. */ }
  return null;
}

const imageDir = () => path.resolve(config.UPLOAD_DIR, "barcodes");
const publicImage = (file: string) => config.PUBLIC_BASE_URL.replace(/\/$/, "") + "/uploads/barcodes/" + file;

async function storeImage(source: string): Promise<string> {
  const url = new URL(source);
  if (!/^img\d*\.jumdata\.com$/.test(url.hostname) || url.port || url.username || url.password)
    throw new Error("Unsupported image host");
  url.protocol = "https:";
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(10000) });
  if (!response.ok || !response.body) throw new Error("Image unavailable");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 5242880) throw new Error("Image too large");
    chunks.push(Buffer.from(chunk));
  }
  const bytes = Buffer.concat(chunks);
  const type = await fileTypeFromBuffer(bytes);
  if (!type || !["image/jpeg", "image/png", "image/webp"].includes(type.mime)) throw new Error("Invalid image");
  const file = createHash("sha256").update(bytes).digest("hex") + "." + type.ext;
  const dir = imageDir();
  await mkdir(dir, { recursive: true });
  const temp = path.join(dir, "." + randomUUID());
  try {
    await writeFile(temp, bytes, { flag: "wx" });
    await rename(temp, path.join(dir, file));
  } finally {
    await rm(temp, { force: true });
  }
  return publicImage(file);
}

export async function lookupBarcode(barcode: string) {
  const gtin = normalizeGtin(barcode);
  const key = "aliyun:" + gtin;
  const [rows] = await db.query<DbRow[]>("SELECT response_body FROM scan_api_cache WHERE barcode = ?", [key]);
  let raw: unknown;
  let expires = 0;
  let price: number | null = null;
  let priceExpires = 0;
  let local: string | null = null;
  if (rows[0]) {
    try {
      const cached = JSON.parse(String(rows[0].response_body));
      if (cached.expires > Date.now() && parseBarcode(cached.raw, gtin)) {
        const item = parseBarcode(cached.raw, gtin)!;
        const file = item.picture_filename?.split("/").pop();
        if (file && /^[a-f0-9]{64}\.(jpg|png|webp)$/.test(file) &&
            (await stat(path.join(imageDir(), file)).catch(() => null))?.isFile()) {
          local = publicImage(file);
        }
        price = cached.price ?? null;
        priceExpires = cached.priceExpires ?? 0;
        if (priceExpires > Date.now() && (!item.picture_filename || local === item.picture_filename))
          return { ...item, price };
        raw = cached.raw;
        if (item.picture_filename && !local && cached.localized) raw = undefined;
        expires = cached.expires;
      }
    } catch { /* Invalid cache entries are refreshed below. */ }
  }
  if (!raw) {
    raw = await fetchBarcode(barcode);
    expires = Date.now() + 86400000;
  }
  const product = parseBarcode(raw, gtin);
  if (!product) return null;
  if (product.picture_filename && !local) {
    try {
      local = await storeImage(product.picture_filename);
    } catch {
      // Never persist a temporary URL; keep the remaining fields usable.
      return { ...product, picture_filename: null, price: priceExpires > Date.now() ? price : await retailPrice(gtin) };
    }
  }
  if (priceExpires <= Date.now()) {
    price = await retailPrice(gtin);
    priceExpires = price == null ? Date.now() + 300000 : expires;
  }
  const response = raw as { data: Record<string, unknown> };
  const stored = { ...response, data: { ...response.data, img: local, imgList: local ? [local] : [], sptmImg: null } };
  await db.execute(
    "INSERT INTO scan_api_cache (barcode, response_body) VALUES (?, ?) ON DUPLICATE KEY UPDATE response_body = VALUES(response_body)",
    [key, JSON.stringify({ expires, raw: stored, localized: true, price, priceExpires })]
  );
  return { ...product, picture_filename: local, price };
}

async function fetchBarcode(barcode: string): Promise<unknown> {
  const appcode = config.ALIYUN_BARCODE_APPCODE;
  if (!appcode) throw new AppError(503, "BARCODE_CONFIG", "未配置阿里云条码服务 AppCode");
  let raw: unknown;
  try {
    const response = await fetch("https://lhsptmxxcx.market.alicloudapi.com/commodity/barcode/query", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { Authorization: "APPCODE " + appcode, "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
      body: new URLSearchParams({ code: barcode })
    });
    if (!response.ok) throw new AppError(502, "BARCODE_HTTP", "条码服务返回 HTTP " + response.status);
    raw = await response.json();
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(502, "BARCODE_REQUEST", "条码服务请求失败");
  }
  return raw;
}

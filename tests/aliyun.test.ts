import { afterEach, expect, it, vi } from "vitest";
import { lookupBarcode, parseBarcode } from "../src/scan/aliyun.js";
import { db } from "../src/db.js";

import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { config } from "../src/config.js";
vi.mock("../src/config.js", () => ({ config: { ALIYUN_BARCODE_APPCODE: "test", PUBLIC_BASE_URL: "https://shop.example" } }));
vi.mock("../src/db.js", () => ({ db: { query: vi.fn(), execute: vi.fn() } }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });
const code = "6920459923009";
const raw = { code: 200, data: { code, goodsName: "测试商品", img: "https://img2.jumdata.com/i.jpg", sptmImg: "barcode", goodsType: "饮料" } };
it("stores the response then serves an equivalent GTIN from cache", async ({ onTestFinished }) => {
  const dir = mkdtempSync(path.join(tmpdir(), "barcode-"));
  config.UPLOAD_DIR = dir;
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const bytes = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==", "base64");
  const request = vi.fn().mockResolvedValueOnce(Response.json(raw))
    .mockResolvedValueOnce(new Response(bytes))
    .mockResolvedValueOnce(new Response('<p class="tts-sp-price"><span class="old-price"><i></i>4.50</span></p>'));
  vi.stubGlobal("fetch", request);
  vi.mocked(db.query).mockResolvedValueOnce([[], []]);
  const result = await lookupBarcode(code);
  expect(result).toMatchObject({ productFullName: "测试商品", gpcname: "饮料", price: 4.5 });
  const image = result!.picture_filename!;
  expect(image).toMatch(/^https:\/\/shop\.example\/uploads\/barcodes\/[a-f0-9]{64}\.jpg$/);
  expect(readFileSync(path.join(dir, "barcodes", path.basename(image)))).toEqual(bytes);
  expect(request.mock.calls[0][1].body.get("code")).toBe(code);
  const [key, body] = vi.mocked(db.execute).mock.calls[0][1] as string[];
  expect(key).toBe("aliyun:0" + code);
  expect(JSON.parse(body).raw.data.img).toBe(image);
  expect(body).not.toContain("jumdata.com");
  vi.mocked(db.query).mockResolvedValueOnce([[{ response_body: body }] as any, []]);
  expect(await lookupBarcode("0" + code)).toEqual(result);
  expect(request).toHaveBeenCalledTimes(3);
});
it("does not persist a broken provider image", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(raw)).mockResolvedValueOnce(new Response("expired")));
  vi.mocked(db.query).mockResolvedValueOnce([[], []]);
  expect(await lookupBarcode(code)).toMatchObject({ productFullName: "测试商品", picture_filename: null });
  expect(db.execute).not.toHaveBeenCalled();
});
it("rejects provider errors and mismatched codes", () => {
  expect(() => parseBarcode({ code: 400 }, "0" + code)).toThrow();
  expect(() => parseBarcode(raw, "06925303723934")).toThrow();
  expect(parseBarcode({ code: 200, data: null }, "0" + code)).toBeNull();
});

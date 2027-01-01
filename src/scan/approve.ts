import type { PoolConnection, ResultSetHeader } from "mysql2/promise";
import type { DbRow } from "../domain/types.js";
import { AppError } from "../errors.js";

export async function approveScan(connection: PoolConnection, id: string, input: { stock: number; reviewer_id?: string | undefined }, shopId: string) {
  const [rows] = await connection.query<DbRow[]>("SELECT * FROM scan_products WHERE id = ? AND shop_id = ? FOR UPDATE", [id, shopId]);
  const scan = rows[0];
  if (!scan) throw new AppError(404, "SCAN_PRODUCT_NOT_FOUND", "扫码商品不存在");
  if (scan.status === "approved") {
    const [products] = await connection.query<DbRow[]>("SELECT id FROM products WHERE product_no = ? AND shop_id = ?", [scan.barcode, scan.shop_id]);
    return { scan_id: id, product_id: products[0] ? String(products[0].id) : null, repeated: true };
  }
  if (scan.status !== "pending") throw new AppError(409, "INVALID_REVIEW_STATUS", "该记录不可审核通过");
  if (scan.category_id === null) throw new AppError(409, "CATEGORY_REQUIRED", "审核通过前必须设置分类");
  const [existing] = await connection.query<DbRow[]>("SELECT id FROM products WHERE product_no = ? AND shop_id = ? FOR UPDATE", [scan.barcode, scan.shop_id]);
  if (existing[0]) {
    await connection.execute("UPDATE scan_products SET status = 'approved', reviewed_by = ? WHERE id = ?", [input.reviewer_id ?? null, id]);
    return { scan_id: id, product_id: String(existing[0].id), repeated: true };
  }
  const [insert] = await connection.execute<ResultSetHeader>("INSERT INTO products (product_no, name, price, category_id, stock, sales_count, status, cover_image, spec, shop_id) VALUES (?, ?, ?, ?, ?, 0, 1, ?, ?, ?)", [scan.barcode, scan.name, scan.price, scan.category_id, input.stock, scan.cover_image, scan.spec ?? null, scan.shop_id]);
  await connection.execute("UPDATE scan_products SET status = 'approved', reviewed_by = ? WHERE id = ?", [input.reviewer_id ?? null, id]);
  return { scan_id: id, product_id: String(insert.insertId), repeated: false };
}

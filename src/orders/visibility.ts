import { db } from "../db.js";
import type { DbRow } from "../domain/types.js";
import { ORDER_STATUSES } from "../domain/types.js";

export const views = [...ORDER_STATUSES, "review", "follow-up"] as const;

// Only the reservation approval transition establishes ownership, never a carrier shipment.
const assignedTo = (alias: "o" | "v") => `EXISTS (SELECT 1 FROM order_status_log l WHERE l.order_id = ${alias}.id
  AND l.from_status = 'pending-payment' AND l.to_status = 'pending-receipt' AND l.operator_id = ?)`;
export const assigned = assignedTo("o");

export function visibleOrders(userId: string, admin: boolean, shopId: string) {
  const scope = admin ? `o.user_id = ? OR (o.status = 'pending-payment' AND o.payment_id IS NULL)
    OR (o.status IN ('pending-receipt','completed') AND ${assigned})` : "o.user_id = ?";
  const sql = `SELECT o.*, o.user_id = ? AS is_buyer,
    COALESCE(NULLIF(u.nickname,''), NULLIF(u.username,''), CONCAT('用户',o.user_id)) AS buyer_name,
    CASE WHEN o.user_id <> ? AND o.status = 'pending-payment' AND o.payment_id IS NULL THEN 'review'
         WHEN o.user_id <> ? AND o.status = 'pending-receipt' THEN 'follow-up'
         WHEN o.status = 'pending-payment' AND o.payment_id IS NULL THEN 'pending-shipment'
         ELSE o.status END AS view_status
    FROM orders o JOIN users u ON u.id = o.user_id WHERE o.shop_id = ? AND (${scope})`;
  return { sql, values: [userId, userId, userId, shopId, userId, ...(admin ? [userId] : [])] };
}

// Administrative queues can overlap the buyer's own orders.
export const reviewQueue = "v.status = 'pending-payment' AND v.payment_id IS NULL";
export const followQueue = `v.status = 'pending-receipt' AND ${assignedTo("v")}`;

export async function orderCounts(userId: string, admin: boolean, shopId: string) {
  const { sql, values } = visibleOrders(userId, admin, shopId);
  const extra = admin ? `, SUM(${reviewQueue}) AS reviews, SUM(${followQueue}) AS following_count` : "";
  const [rows] = await db.query<DbRow[]>(`SELECT view_status, COUNT(*) AS total ${extra} FROM (${sql}) v GROUP BY view_status`, admin ? [userId, ...values] : values);
  const counts = Object.fromEntries(views.map(status => [status, 0]));
  for (const row of rows) counts[String(row.view_status)] = Number(row.total);
  if (admin) {
    counts.review = rows.reduce((sum, row) => sum + Number(row.reviews), 0);
    counts["follow-up"] = rows.reduce((sum, row) => sum + Number(row.following_count), 0);
  }
  return counts;
}

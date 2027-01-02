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
    CASE WHEN ? = 'admin' AND o.status = 'pending-payment' AND o.payment_id IS NULL THEN 'review'
         WHEN o.user_id <> ? AND o.status = 'pending-receipt' THEN 'follow-up'
         WHEN o.status = 'pending-payment' AND o.payment_id IS NULL THEN 'pending-shipment'
         ELSE o.status END AS view_status
    FROM orders o JOIN users u ON u.id = o.user_id WHERE o.shop_id = ? AND (${scope})`;
  return { sql, values: [userId, admin ? "admin" : "buyer", userId, shopId, userId, ...(admin ? [userId] : [])] };
}

// Approval moves the buyer directly to receipt. The approver's shipping queue
// overlaps that buyer view when an administrator approves their own order.
export const shippingQueue = `v.status = 'pending-receipt' AND ${assignedTo("v")}`;

export async function orderCounts(userId: string, admin: boolean, shopId: string) {
  const { sql, values } = visibleOrders(userId, admin, shopId);
  const extra = admin ? `, SUM(CASE WHEN ${shippingQueue} THEN 1 ELSE 0 END) AS shipping` : "";
  const [rows] = await db.query<DbRow[]>(`SELECT view_status, COUNT(*) AS total ${extra} FROM (${sql}) v GROUP BY view_status`, admin ? [userId, ...values] : values);
  const counts = Object.fromEntries(views.map(status => [status, 0]));
  for (const row of rows) counts[String(row.view_status)] = Number(row.total);
  if (admin) {
    const shipping = rows.reduce((sum, row) => sum + Number(row.shipping), 0);
    counts["pending-shipment"] = shipping;
    counts["follow-up"] = shipping;
  }
  return counts;
}

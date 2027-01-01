import cors from "cors";
import express from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import multer from "multer";
import path from "node:path";
import { addressesRouter } from "./addresses/router.js";
import { adminRouter } from "./admin/router.js";
import { authRouter } from "./auth/router.js";
import { cartRouter } from "./cart/router.js";
import { catalogRouter } from "./catalog/router.js";
import { config } from "./config.js";
import { couponsRouter, meCouponsRouter } from "./coupons/router.js";
import { db } from "./db.js";
import { AppError } from "./errors.js";
import type { ResultSetHeader } from "mysql2";
import { favoritesRouter } from "./favorites/router.js";
import { authenticate, errorHandler, notFound, requestContext } from "./middleware.js";
import { checkoutRouter, ordersRouter } from "./orders/router.js";
import { orderPayments, paymentCallbacks, payments } from "./payments/router.js";
import { resourceRouter } from "./resources/router.js";
import { scanRouter, uploadsRouter } from "./scan/router.js";
import { appRouter } from "./system/router.js";
import { meRouter } from "./users/router.js";
import { userAuth } from "./auth/middleware.js";
import { listShops, shopScope } from "./shops.js";

function corsOrigin() {
  if (config.CORS_ORIGIN.trim() === "*") return "*";
  return config.CORS_ORIGIN.split(",").map((item) => item.trim()).filter(Boolean);
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(cors({ origin: corsOrigin() }));
  app.use(express.json({ limit: "1mb", verify: (req, _res, buffer) => { (req as express.Request).rawBody = Buffer.from(buffer); } }));
  app.use(requestContext);
  app.use("/uploads", express.static(path.resolve(config.UPLOAD_DIR), { fallthrough: false, maxAge: "7d" }));

  app.get(`${config.API_PREFIX}/health`, async (_req, res) => {
    await db.query("SELECT 1");
    res.json({ data: { status: "ok", timestamp: new Date().toISOString() } });
  });

  const sensitiveLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false });
  const logForm = multer({ limits: { fields: 32, fieldSize: 32 * 1024, parts: 33 } }).none();
  app.post(`${config.API_PREFIX}/logs`, rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: "draft-8",
    legacyHeaders: false
  }), express.text({ limit: "1mb" }), logForm, async (req, res) => {
    const body: unknown = req.body;
    if (body === undefined) {
      throw new AppError(400, "INVALID_LOG_BODY", "请发送 JSON、纯文本或 form-data 日志");
    }
    const params = typeof body === "string" ? body : JSON.stringify(body);
    const [result] = await db.execute<ResultSetHeader>(
      "INSERT INTO request_logs (params) VALUES (?)",
      [params]
    );
    res.status(201).json({ data: { id: String(result.insertId) } });
  });
  app.use(`${config.API_PREFIX}/auth`, sensitiveLimit, authRouter);
  app.get(`${config.API_PREFIX}/me/shops`, userAuth, listShops);
  app.use(["me", "home", "products", "cart", "favorites", "checkout", "orders", "scan"]
    .map(path => `${config.API_PREFIX}/${path}`), userAuth, shopScope);
  app.use(`${config.API_PREFIX}/me/coupons`, sensitiveLimit, meCouponsRouter);
  app.use(`${config.API_PREFIX}/me`, meRouter);
  app.use(config.API_PREFIX, catalogRouter);
  app.use(`${config.API_PREFIX}/cart`, cartRouter);
  app.use(`${config.API_PREFIX}/favorites`, favoritesRouter);
  app.use(`${config.API_PREFIX}/addresses`, addressesRouter);
  app.use(`${config.API_PREFIX}/checkout`, sensitiveLimit, checkoutRouter);
  app.use(`${config.API_PREFIX}/orders`, sensitiveLimit, orderPayments);
  app.use(`${config.API_PREFIX}/orders`, ordersRouter);
  app.use(`${config.API_PREFIX}/payments`, payments);
  app.use(config.API_PREFIX, paymentCallbacks);
  app.use(`${config.API_PREFIX}/coupons`, sensitiveLimit, couponsRouter);
  app.use(`${config.API_PREFIX}/scan`, sensitiveLimit, scanRouter);
  app.use(`${config.API_PREFIX}/uploads`, sensitiveLimit, uploadsRouter);
  app.use(`${config.API_PREFIX}/app`, appRouter);
  app.use(`${config.API_PREFIX}/admin`, adminRouter);
  app.use(`${config.API_PREFIX}/resources`, authenticate, (req, res, next) => {
    // Raw tables span multiple shops; only the service token has global access.
    if (!req.user) return next();
    res.status(403).json({ error: { code: "SHOP_SCOPE_REQUIRED", message: "请使用店铺业务接口" } });
  }, resourceRouter);
  app.use(notFound);
  app.use(errorHandler);
  return app;
}

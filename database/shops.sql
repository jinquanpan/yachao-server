-- Run once after schema.sql. Existing users and historical records belong to shop 1.
CREATE TABLE shops (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  name VARCHAR(80) NOT NULL,
  enabled TINYINT NOT NULL DEFAULT 1
);
INSERT INTO shops (id,name) VALUES (1,'山海灵感便利店');
CREATE TABLE user_shops (
  user_id BIGINT NOT NULL,
  shop_id BIGINT NOT NULL,
  PRIMARY KEY (user_id, shop_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (shop_id) REFERENCES shops(id)
);
INSERT INTO user_shops (user_id,shop_id) SELECT id,1 FROM users;
ALTER TABLE products ADD shop_id BIGINT NOT NULL DEFAULT 1,
  DROP INDEX uk_products_product_no, ADD UNIQUE KEY uk_shop_product (shop_id,product_no),
  ADD FOREIGN KEY (shop_id) REFERENCES shops(id);
ALTER TABLE scan_products ADD shop_id BIGINT NOT NULL DEFAULT 1,
  ADD INDEX idx_shop_scan (shop_id,barcode), ADD FOREIGN KEY (shop_id) REFERENCES shops(id);
ALTER TABLE orders ADD shop_id BIGINT NOT NULL DEFAULT 1,
  ADD INDEX idx_shop_orders (shop_id,status,user_id), ADD FOREIGN KEY (shop_id) REFERENCES shops(id);

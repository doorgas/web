-- Secondary indexes for the storefront's hot queries.
--
-- The tables had no secondary indexes at all, so order history, the driver
-- screens, chat polling, incoming-call polling and loyalty look-ups scanned
-- whole tables on every request. The same indexes are declared in
-- src/lib/schema.ts.
--
-- HOW TO APPLY (the application does not run this by itself)
--   1. The database is shared with the admin panel: take a backup first.
--   2. Run SHOW INDEX FROM <table>; for the tables below and skip any
--      statement whose columns are already indexed.
--   3. Run the statements one at a time, ideally at a quiet hour. On InnoDB
--      they build online and do not block reads or writes; re-running one
--      only fails with "Duplicate key name", which is harmless.
--
-- Do NOT use "drizzle-kit push" against this database to apply them: the
-- schema file in this repository does not describe the admin panel's tables
-- and push would try to reconcile (drop) what it does not know.

CREATE INDEX idx_user_phone ON `user` (`phone`);
CREATE INDEX idx_products_category_active ON `products` (`category_id`, `is_active`);
CREATE INDEX idx_product_variants_product ON `product_variants` (`product_id`, `is_active`, `position`);
CREATE INDEX idx_product_inventory_product_variant ON `product_inventory` (`product_id`, `variant_id`);
CREATE INDEX idx_orders_user_created ON `orders` (`user_id`, `created_at`);
CREATE INDEX idx_orders_driver_delivery ON `orders` (`assigned_driver_id`, `delivery_status`);
CREATE INDEX idx_orders_type_created ON `orders` (`order_type`, `created_at`);
CREATE INDEX idx_order_items_order ON `order_items` (`order_id`);
CREATE INDEX idx_user_loyalty_points_user ON `user_loyalty_points` (`user_id`);
CREATE INDEX idx_loyalty_history_user_type_created ON `loyalty_points_history` (`user_id`, `transaction_type`, `created_at`);
CREATE INDEX idx_loyalty_history_order ON `loyalty_points_history` (`order_id`);
CREATE INDEX idx_product_tags_product ON `product_tags` (`product_id`);
CREATE INDEX idx_call_sessions_receiver_status ON `twilio_call_sessions` (`receiver_id`, `status`);
CREATE INDEX idx_call_sessions_conversation_status ON `twilio_call_sessions` (`conversation_id`, `status`);
CREATE INDEX idx_chat_conversations_customer ON `chat_conversations` (`customer_id`, `is_active`);
CREATE INDEX idx_chat_conversations_driver ON `chat_conversations` (`driver_id`, `is_active`);
CREATE INDEX idx_chat_conversations_order ON `chat_conversations` (`order_id`);
CREATE INDEX idx_chat_messages_conversation_created ON `chat_messages` (`conversation_id`, `created_at`);
CREATE INDEX idx_driver_rejections_driver_order ON `driver_order_rejections` (`driver_id`, `order_id`);

-- Optional, only after checking that no user has more than one row:
--   SELECT user_id, COUNT(*) FROM user_loyalty_points GROUP BY user_id HAVING COUNT(*) > 1;
-- A unique index then guarantees a single loyalty account per user:
--   DROP INDEX idx_user_loyalty_points_user ON `user_loyalty_points`;
--   CREATE UNIQUE INDEX uq_user_loyalty_points_user ON `user_loyalty_points` (`user_id`);

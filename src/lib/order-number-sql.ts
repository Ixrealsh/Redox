/**
 * Public order numbers, assigned by the database.
 *
 * The number is handed out by a trigger the moment an order is confirmed — paid,
 * recorded as cash on delivery, or moved into fulfilment — whichever code path
 * did it: checkout, the Paystack webhook, the reconciliation sweep, the admin
 * panel or the Telegram bot. A checkout that is still waiting on its payment,
 * or whose payment failed, never gets one.
 *
 * Numbers come from a one-row counter updated in the same transaction as the
 * order, so they run in order without gaps: a rolled-back payment confirmation
 * rolls its number back too. Once given, a number is never changed or removed.
 *
 * Kept apart from catalog-db.ts so the tests can run exactly these statements.
 */

/** Recorded in `schema_migrations` once existing orders have been numbered. */
export const ORDER_NUMBER_MIGRATION = 'orders_order_number_v1';

/**
 * Run in order, one statement each (the serverless driver takes one statement
 * per query). Every one is safe to run again on each cold start.
 */
export const orderNumberSchemaSql: readonly string[] = [
  `ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_number INTEGER`,

  `CREATE TABLE IF NOT EXISTS order_number_counter (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    last_value INTEGER NOT NULL CHECK (last_value >= 0)
  )`,

  // Mirrors earnsOrderNumber() in order-reference.ts.
  `CREATE OR REPLACE FUNCTION order_earns_number(p_payment_status TEXT, p_payment_method TEXT, p_status TEXT)
  RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $fn$
    SELECT COALESCE(
      p_payment_status IN ('paid', 'refunded')
      OR (p_payment_status = 'unpaid' AND p_payment_method = 'COD')
      OR p_status IN ('Processing', 'Shipped', 'Delivered'),
      FALSE
    )
  $fn$`,

  // The counter starts above every row id that existed when it was first
  // needed, so a new number can never repeat a number some customer was shown
  // under the old scheme (when every checkout was RD-<row id>).
  `CREATE OR REPLACE FUNCTION next_order_number(p_floor INTEGER)
  RETURNS INTEGER LANGUAGE plpgsql AS $fn$
  DECLARE
    next_value INTEGER;
  BEGIN
    UPDATE order_number_counter SET last_value = last_value + 1 WHERE id RETURNING last_value INTO next_value;
    IF next_value IS NULL THEN
      INSERT INTO order_number_counter (id, last_value)
      VALUES (TRUE, GREATEST(
        COALESCE((SELECT MAX(id) FROM orders), 0),
        COALESCE((SELECT MAX(order_number) FROM orders), 0),
        COALESCE(p_floor, 0)
      ) + 1)
      ON CONFLICT (id) DO UPDATE SET last_value = order_number_counter.last_value + 1
      RETURNING last_value INTO next_value;
    END IF;
    RETURN next_value;
  END;
  $fn$`,

  `CREATE OR REPLACE FUNCTION assign_order_number()
  RETURNS trigger LANGUAGE plpgsql AS $fn$
  BEGIN
    -- A number, once given, stays with its order.
    IF TG_OP = 'UPDATE' AND OLD.order_number IS NOT NULL THEN
      NEW.order_number := OLD.order_number;
      RETURN NEW;
    END IF;
    IF NEW.order_number IS NULL
       AND order_earns_number(NEW.payment_status, NEW.payment_method, NEW.status) THEN
      IF EXISTS (SELECT 1 FROM schema_migrations WHERE name = '${ORDER_NUMBER_MIGRATION}') THEN
        NEW.order_number := next_order_number(NEW.id);
      ELSE
        -- Existing orders not numbered yet keep the number they always had.
        NEW.order_number := NEW.id;
      END IF;
    END IF;
    RETURN NEW;
  END;
  $fn$`,

  `CREATE OR REPLACE TRIGGER orders_assign_number
  BEFORE INSERT OR UPDATE ON orders
  FOR EACH ROW EXECUTE FUNCTION assign_order_number()`,

  /**
   * Once only, across every instance: existing confirmed orders keep the number
   * they already had (their row id), and the counter starts above every row id.
   * Unconfirmed checkouts lose the number they were shown; they get a fresh one
   * if their payment is ever confirmed.
   */
  `WITH claim AS (
    INSERT INTO schema_migrations (name) VALUES ('${ORDER_NUMBER_MIGRATION}')
    ON CONFLICT (name) DO NOTHING
    RETURNING name
  ), numbered AS (
    UPDATE orders SET order_number = id
    WHERE EXISTS (SELECT 1 FROM claim)
      AND order_number IS NULL
      AND order_earns_number(payment_status, payment_method, status)
    RETURNING id
  )
  INSERT INTO order_number_counter (id, last_value)
  SELECT TRUE, GREATEST(
    COALESCE((SELECT MAX(id) FROM orders), 0),
    COALESCE((SELECT MAX(order_number) FROM orders), 0)
  )
  WHERE EXISTS (SELECT 1 FROM claim)
  ON CONFLICT (id) DO UPDATE
    SET last_value = GREATEST(order_number_counter.last_value, EXCLUDED.last_value)`
];

/** Separate, because a duplicate left by hand must not stop checkout. */
export const orderNumberIndexSql =
  `CREATE UNIQUE INDEX IF NOT EXISTS orders_order_number_uidx ON orders (order_number) WHERE order_number IS NOT NULL`;

/** Database guards also cover concurrent requests from stale admin tabs. */
export const phonePaymentGuardSql = `
CREATE OR REPLACE FUNCTION guard_phone_payment() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF OLD.payment_reference LIKE 'RDX-IP-%' THEN
    IF TG_OP = 'DELETE' THEN
      -- Paystack's final answer was "not paid", so there is nothing left to reconcile.
      IF OLD.payment_status IN ('failed', 'abandoned') AND OLD.order_number IS NULL THEN
        RETURN OLD;
      END IF;
      RAISE EXCEPTION 'Phone payment records must be retained for reconciliation.';
    END IF;
    IF ROW(NEW.price, NEW.items, NEW.customer_phone, NEW.customer_email,
           NEW.payment_reference, NEW.payment_method, NEW.momo_number)
       IS DISTINCT FROM
       ROW(OLD.price, OLD.items, OLD.customer_phone, OLD.customer_email,
           OLD.payment_reference, OLD.payment_method, OLD.momo_number) THEN
      RAISE EXCEPTION 'An initiated phone payment locks the amount, items and payment details.';
    END IF;
    IF NEW.payment_status = 'paid' AND OLD.payment_status <> 'paid'
       AND NEW.paystack_transaction_id IS NULL THEN
      RAISE EXCEPTION 'Verify the phone payment with Paystack before marking it paid.';
    END IF;
    IF OLD.payment_status IN ('paid', 'refunded') AND NEW.payment_status NOT IN ('paid', 'refunded') THEN
      RAISE EXCEPTION 'A verified phone payment cannot be undone manually.';
    END IF;
    IF NEW.payment_status = 'refunded' AND OLD.payment_status NOT IN ('paid', 'refunded') THEN
      RAISE EXCEPTION 'An unverified phone payment cannot be marked refunded.';
    END IF;
    IF NEW.status IN ('Processing', 'Shipped', 'Delivered') AND NEW.payment_status <> 'paid' THEN
      RAISE EXCEPTION 'Verify payment before fulfilling this order.';
    END IF;
  END IF;
  -- NEW is null when deleting, and a BEFORE trigger that returns null
  -- silently cancels the delete.
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$fn$;
`;

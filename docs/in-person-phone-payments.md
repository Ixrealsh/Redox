# In-person phone payments

The form has three steps. Add items, enter customer and delivery details, then review payment. Collection is selected by default. Extras, discounts and notes are available on Items. Email is optional on Customer.

Choose **Ask for MoMo** on Payment. Choose MTN, ATMoney or Telecel and confirm the total, phone number and network. Press **Create & request MoMo** to save and send the request. The customer authorizes on their own phone. Changing payment details clears consent.

Responses requiring OTP, PIN or other additional input are reported as unsupported and leave the order unpaid. The provider may already have sent an authentication SMS. This integration cannot disable provider authentication. Reconcile that reference before arranging another payment.

**Paid already** retains cash, bank transfer and MoMo already received. **Pay later** retains unpaid / cash-on-delivery orders. Existing unpaid orders can also request a phone payment from Orders.

Customer email is optional. When blank, the server uses `getAdminEmail()`: `ADMIN_EMAIL` if configured, otherwise the existing store-owner email. This fallback is used only for Paystack and is not saved as the customer's address. Paystack email receipts may therefore go to the admin. Invalid nonblank customer or admin email addresses are rejected before starting a request.

The amount comes from the saved, server-priced order, including its discount, extras and delivery. No additional gateway surcharge is added to in-person orders; the merchant absorbs Paystack fees.

## Deployment

- Run the Next.js server with PostgreSQL (`DATABASE_URL`) and a server-only `PAYSTACK_SECRET_KEY`. Static hosting alone cannot run this flow.
- Enable Ghana Mobile Money on the Paystack account. Test with a test key and Paystack's documented test numbers before using live credentials.
- Configure Paystack's webhook to `https://YOUR_DOMAIN/api/paystack/webhook` over HTTPS. Existing HMAC verification and authenticated transaction verification handle confirmation.
- Keep the existing reconciliation cron configured with `CRON_SECRET`. The panel also checks the request every 15 seconds for four minutes, and **Check Paystack** remains available afterwards.
- Database initialization installs a payment-record trigger automatically. The runtime database role must have the same schema migration privileges used by the existing catalog initialization.

If a webhook cannot independently verify a transaction, it returns HTTP 503 so Paystack can retry. The public hosted-checkout fallback cannot initialize or rotate references for these admin phone requests.

## Failure handling

The database atomically claims one request per order before contacting Paystack. Duplicate submissions cannot send another prompt. A timeout does not clear that claim: the provider may already have accepted the charge. Refresh and check Paystack using the saved reference.

This version intentionally supports one phone-payment attempt per order. There is no automatic resend or new-reference retry after a decline, timeout or server interruption. Reconcile the original request in Paystack before arranging an alternative payment; do not create a replacement payment while the original is pending or unknown. A server interruption between saving the claim and contacting Paystack may require manual reconciliation. Adding retries requires a durable attempt ledger and reconciliation for every historical reference.

Once requested, the amount, line items, phone, email and reference are locked, manual payment overrides are blocked, and the record cannot be deleted. Successful requests still pass independent server verification of reference, transaction ID, channel, currency and amount before the normal stock/payment transition. Network failures cannot guarantee delivery of a phone prompt; provider acceptance is not proof of payment.

Provider documentation: https://paystack.com/docs/payments/payment-channels/#mobile-money

## Verification

Run `npm run verify` for types, lint, Node tests and the production build. Tests cover forged webhook signatures, payment mismatches, retry behavior, concurrent creation and settlement, database rollback, optional email, preserved manual methods and authorization boundaries. PostgreSQL behavior is exercised with PGlite; provider boundaries are mocked and do not charge customers.

The browser test in `tests/browser/phone-payment.cjs` uses Playwright and Edge. Start a local dev server on port 3108 with `DATABASE_URL=disabled-for-phone-browser-test`, `PAYSTACK_SECRET_KEY=your_paystack_secret_key_here`, `ADMIN_EMAIL=admin@example.com` and `ADMIN_SESSION_SECRET=local-phone-browser-fixture-secret`. Use these nonempty sentinel values so dotenv cannot load real database/payment credentials. Point `PLAYWRIGHT_MODULE_PATH` at a separate Playwright installation, then run `node tests/browser/phone-payment.cjs`. All browser API requests are intercepted, including database setup and order creation. Never use the fixture session secret on a deployed site.

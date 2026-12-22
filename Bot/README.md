# REDOX Telegram admin assistant

Paste or forward customer text into your private Telegram bot. It drafts short, plain-English replies, checks live products and stock, suggests options, asks for missing details, looks up orders and prepares manually paid in-person orders. Only allowed admins can use it.

## Setup

1. Create a bot through [@BotFather](https://t.me/BotFather). Copy `Bot/.env.example` to `Bot/.env` if needed and set `TELEGRAM_BOT_TOKEN` there. Never use public website variables for secrets.
2. Set `TELEGRAM_ADMIN_IDS` to your numeric Telegram user ID (not your username), or comma-separated admin IDs. Your own incoming message's `message.from.id` in Telegram's `getUpdates` response provides this ID before starting the service.
3. Set `STORE_URL` to the website. Configure matching `STORE_INTEGRATION_SECRET` values on the bot and website for live catalogue access. Generate a DIFFERENT random secret of at least 32 characters for `STORE_BOT_SECRET`, and set it on both services for order access. Restart/redeploy the website after updating its environment.
4. Set `AI_PROVIDER=claude` with `ANTHROPIC_API_KEY`, or `AI_PROVIDER=gemini` with `GEMINI_API_KEY`. Set `AI_MODEL` to a model ID available to your provider/account. An explicit model is required.
5. Add your approved returns, printing, sizing, opening hours and collection policies to `policies.md`. Missing policies are referred to you instead of invented.
6. Set `BOT_ENABLED=true`. From `Bot`, run `npm ci` then `npm start` with Node 22.15+. Hosting root: `Bot`; host: `0.0.0.0`. The bot and website run separately.

On a computer the bot uses long polling, which needs no public address. If this Telegram bot already has a webhook (the Render copy sets one), polling refuses to start so it never takes the server's messages; to move the bot to a computer, remove it with Telegram's `deleteWebhook` method first. On Render it runs in webhook mode at `/telegram/webhook` (see KAPSO.md). Send `/start` for the button panel. For WhatsApp customer support (the bot answers customers directly and alerts you here when a person is needed; reply to an alert to answer them), follow [Kapso setup](KAPSO.md). Quick local test: `npm run dev:whatsapp`. Telegram works independently with KAPSO_ENABLED=false.

Run ONE instance on an always-on service with persistent writable storage. Set `BOT_STATE_FILE` to that disk, for example `/app/data/telegram-state.json`. Do not use ephemeral/serverless storage. State contains conversations, customer details, pending orders and processed-update offsets; restrict access and manage retention/backups. Invalid state stops startup rather than silently losing history. `/health` checks the HTTP process, not upstream provider health.

## Daily use

- Send any question directly. Normal messages continue the active conversation.
- For another customer, send `/newcustomer` then their message, or `/newcustomer Do you have black shirts?` in one message.
- Use Telegram's Reply on either your earlier message or the bot's reply to return to that customer's conversation. This works after restarting the bot because message links are saved. For an older message without a saved link, Reply starts a separate conversation using only its quoted text.
- Send an order number (`RD-123`), numeric ID, or customer name for a short order summary. If a name matches multiple orders, choose the order number. Ask for full order details when you need contact/address information.
- Paste or forward TEXT. Photos, voice notes and documents are not interpreted; type the relevant details.
- Short replies have a Copy reply button. Telegram limits that button to 256 characters. For longer plain-text replies, hold/right-click and copy the whole message. Very long replies split without dropping text. `/copy` repeats the last customer reply. Shopping replies contain only the customer message.
- `/reset` optionally clears recent context. `/cancel` discards its pending order preview. Neither cancels a saved website order.

## Manually paid orders

Ask to record an in-person order. Provide customer name, Ghana phone number (optional for pickup), chosen products/colours/sizes/quantities, collection/delivery, payment method and any approved extras/discounts. Cash, received MoMo and bank transfers are supported. The bot does not independently verify money received or initiate phone charges.

The website validates details and calculates current prices, wholesale rates, delivery and totals. Send the itemised preview to the customer. Once they agree, tap Customer confirmed all details, then confirm full payment by choosing to place the order with or without SMS. The preview expires in 15 minutes. New text in the same conversation invalidates its old preview. Starting another customer does not affect other conversations: each payment button stays tied to its own order. After you confirm manual payment, the bot saves the order and returns its order number to copy to the customer.

Saved orders appear in website admin Orders, record manual payment and reserve stock atomically. Your normal automatic delivery dispatch may run. Choose confirmation SMS per order. Skipped confirmations stay out of automatic retries. Pickup without a phone only offers the no-SMS option. Deploy the updated website before updating the bot. If it fails, check Orders. The website reconciliation job retries eligible unsent confirmations when scheduled. Stock and prices are checked again at save time; changed totals require a fresh preview. Retrying the same preview cannot create a second order or deduct stock twice. If a connection drops, retry the SAME payment button; check website Orders before preparing another draft. A pasted payment claim cannot itself save an order.

Refunds, catalogue edits, changes to existing orders, phone payment requests and dispatch overrides stay in the website admin panel. AI can misunderstand messages: read the preview and verify selections before confirming.

## Verification

`npm test` in Bot tests access restrictions, reply-based conversations, new-customer isolation, restart persistence, name lookups and legacy-state migration, copy behaviour, confirmation gates and provider formatting. Website tests cover signed previews, stale totals, authentication and duplicate saves. Automated tests do not contact real Telegram chats, charge money or create production orders.

Reference: [Telegram Bot API](https://core.telegram.org/bots/api).

## Render deployment

Deploy the website routes first, with both matching store secrets, database, SMS credentials and payment reconciliation cron configured. Stop local polling before starting the Render instance. Use the root render.yaml Blueprint for a paid web service with a 1 GB persistent disk at /var/data. Use the public HTTPS website as STORE_URL. Set the secrets in Render. Avoid copying local HOST, PORT or state paths.

Run npm run check in Bot to check Telegram, disk writes and store access. Add -- --ai for a live generation test. Only one poller should run per Telegram token. Existing local history stays on this computer unless the state file is transferred privately while both pollers are stopped.

With MODELFLARE_CLAUDE_MODEL set, the bot tries Claude via ModelFlare first, then Gemini 4 Hydrogen on the second key, Gemini 3.8 Flash on the first key, and DeepSeek Flash. Set MODELFLARE_CLAUDE_KEY for a separate Claude-enabled group or enable Claude on the existing key. The two Gemini models use low thinking to keep replies responsive. For the third option, create a ModelFlare API key in the deepseek-stable group with deepseek-v4.1-flash available and set MODELFLARE_API_KEY. A failing provider moves behind available providers. No local retry timer blocks the next request. Fallback sends the current conversation context to the configured provider. Use /ai for configured models and last results, /retry after a failed request, and /location East Legon for direct delivery lookup. Select a suggested place, copy the confirmation to the customer, and tap the confirmation button only after they agree.

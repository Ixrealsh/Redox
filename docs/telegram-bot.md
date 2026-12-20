# Telegram bot integration

The admin assistant runs on private Telegram. [Kapso WhatsApp](../Bot/KAPSO.md) can also answer customers directly. See [setup and usage](../Bot/README.md).

Website settings: `STORE_INTEGRATION_SECRET` for read-only catalogue access and a separate `STORE_BOT_SECRET` for order previews, confirmations and lookups. Use different random secrets of at least 32 characters and match each on the bot service. Keep the Telegram token only on the bot service.

The bot uses polling, a numeric admin allowlist and persistent state. Existing customer WhatsApp links still reach the merchant; Telegram is the merchant's private assistant for pasted or forwarded customer questions.

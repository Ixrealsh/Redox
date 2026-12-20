# REDOX WhatsApp bot (Kapso)

Customers message your Kapso WhatsApp number. The bot answers straight away from live website stock: prices, colours, sizes, size advice, delivery towns and order status. When a customer wants a person, or their order is ready to finish, the Telegram admins get an alert. **Reply to that alert in Telegram and your reply goes to the customer on WhatsApp.**

```
Customer (WhatsApp) → Kapso → webhook → this bot → live website stock + AI → reply via Kapso
                                              └→ Telegram alerts → you reply → Kapso → customer
```

## 1. Test with the Kapso sandbox

1. **Join the sandbox from your phone.** In [Kapso](https://app.kapso.ai) open **WhatsApp → Sandbox → Add Test Number**, enter your WhatsApp number and send the 6-character activation code from that phone within 15 minutes.
2. **Fill in `Bot/.env`** (never commit it):

   | Setting | Value |
   | --- | --- |
   | `KAPSO_API_KEY` | Kapso → Integrations → API keys |
   | `KAPSO_PHONE_NUMBER_ID` | Phone Number ID(s), comma separated. `npm run kapso:check` lists them. Include the sandbox ID while testing. |
   | `KAPSO_WEBHOOK_SECRET` | Any random text of 32+ characters: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |

3. **Start the website and the bot.** The website must be reachable at `STORE_URL`. Then, from `Bot`:

   ```sh
   npm run dev:whatsapp                # add -- --no-telegram if the bot is also running on Render
   ```

   It opens a free HTTPS tunnel, points the Kapso webhook at it and starts the bot. Wait for `✔ Kapso can reach this bot`.
4. **Message the sandbox number from your phone** ("hi", then "do you have black tees in L?"). The bot answers within a few seconds.

To send a message yourself: `npm run kapso:send -- 233XXXXXXXXX "Hello" --sandbox`.

### The 24-hour rule

WhatsApp only allows free-form messages within 24 hours of the customer's **last message to you**. After that, only approved templates can be sent, and the sandbox cannot send templates. If a send fails with "has not messaged in the last 24 hours", message the business number from that phone first. The bot and `/wasay` tell you this plainly instead of failing silently.

## 2. Go live on Render

Use the root `render.yaml` (one instance, persistent disk at `/var/data`). In Render → Environment set:

| Setting | Value |
| --- | --- |
| `KAPSO_ENABLED` | `true` |
| `KAPSO_API_KEY`, `KAPSO_PHONE_NUMBER_ID`, `KAPSO_WEBHOOK_SECRET` | as above (use your real number's ID; drop the sandbox ID if you like) |
| `KAPSO_STATE_FILE` | `/var/data/whatsapp.sqlite` |

On every start the bot points the Kapso webhook at `RENDER_EXTERNAL_URL/webhooks/kapso` by itself. It updates its own old receiver (for example a test tunnel) and never touches unrelated receivers. Set `KAPSO_WEBHOOK_URL` only to override that, or `KAPSO_AUTO_WEBHOOK=false` to manage webhooks by hand.

Check it worked:

- Open `https://YOUR-SERVICE.onrender.com/webhooks/kapso`. It should say *REDOX WhatsApp webhook is ready.*
- In Telegram send `/wastatus`. "Last webhook" should update when a customer writes.
- Locally, with the same `.env` values: `npm run kapso:check` and `npm run check`.

Run only one bot that polls Telegram. When Render runs it, test locally with `npm run dev:whatsapp -- --no-telegram`. While the tunnel runs, though, the webhook points at your PC, and Render takes it back on its next restart.

## 3. Daily use from Telegram

| You do | What happens |
| --- | --- |
| Reply to a WhatsApp alert | Your text goes to that customer. The bot stays quiet in that chat. |
| `/wasay 233XXXXXXXXX message` | Same, without an alert to reply to. |
| `/wabot 233XXXXXXXXX` | Hands the chat back to the bot. It also comes back by itself after 12 quiet hours (`KAPSO_HANDOFF_HOURS`). |
| `/wahold 233XXXXXXXXX` | Pauses the bot for that customer. |
| `/wa` | Recent chats: 🤖 bot, 🙋 with staff, 🛒 order to finish, ⚠️ delivery issue. |
| `/wa 233XXXXXXXXX` then `/draft` | Opens the chat here to prepare and save the order with the usual payment buttons. |
| `/wastatus` | Numbers, last webhook, last delivery problem. |

You get an alert when a customer asks for a person, confirms an order (with the summary), sends messages while you are handling the chat, when a reply cannot be delivered, or when the AI is down (at most every 30 minutes).

## 4. The brain: memory, teaching and training

The bot keeps a long-term brain in **Neon Postgres** (set `DATABASE_URL`) or, without it, in a local file (`data/brain.sqlite`). It only creates tables starting with `bot_`, so it can live in the same Neon project as the website.

**Connect Neon:** in Neon open your project → **Connect** → copy the connection string (`postgresql://…`). Paste it after `DATABASE_URL=` in `Bot/.env` (on Render: Environment → `DATABASE_URL`). Restart the bot and run `npm run check`; it shows `Postgres (…)` when connected. The tables are created on first start.

**Teach it what the website doesn't show** (printing prices, bulk deals, opening hours, how pickup works, anything offline):

| You send | What happens |
| --- | --- |
| `/teach Printing: we print logos on tees and hoodies, minimum 10, 3 to 5 days` | Saved as note #N. The bot uses it whenever a question is about printing. |
| `/knowledge` (or `/knowledge print`) | Lists notes. 📌 always used, 🎓 learned from a question. |
| `/pin N` | The note goes into every answer (good for hours or a current promo). |
| `/editnote N new text`, `/forget N` | Change or delete a note. |

**Training.** When the bot can't answer, it tells the customer an admin is coming, alerts **every** admin, and saves the question. Then either:

- reply to the alert in Telegram: your answer goes to the customer, and the bot asks *Save this as the answer?*; or
- `/questions` lists them, and `/answer N your answer` replies to everyone still waiting **and** teaches the bot. Next time the same question gets your answer instantly, with no AI call.

**Customer memory.** The bot remembers each customer's name, sizes, colours, towns, what they liked and past orders, and keeps a short summary of older chats (one small AI call per dozen messages). Recent messages stay word for word. `/customer 233XXXXXXXXX` shows it, `/note 233XXXXXXXXX prefers pickup` adds a note the bot will use, `/forgetcustomer 233XXXXXXXXX` erases it.

**Full control:**

| You send | What happens |
| --- | --- |
| `/bot` | Status of everything: on or off, database, notes, open questions, who is waiting, AI. |
| `/bot off` / `/bot on` | Off: customers get the away message once (every 6 hours at most) and every message comes to you. |
| `/settings`, `/set away …`, `/set handoff …` | The messages customers get when the bot is off or calls an admin. |
| `/set reminder 10` | Admins are reminded once if a waiting customer has no answer after 10 minutes (`0` = off). |
| `/set style call customers boss, light Pidgin` | Extra guidance for how the bot talks. |
| `/set learn off` | Stop saving training questions. |

**Website tools from Telegram** (admins only; changes always ask you to press **Confirm**): `/orders`, `/orders pending`, `/orders today`, `/sales today|week|month`, `/lowstock`, `/ship 123`, `/setstatus 123 delivered`, `/stock productslug black L 12`. You can also just ask in words ("how much did we sell this week?", "mark RD-123 as shipped").

## What the bot handles by itself

- Several quick messages in a row get **one** combined answer.
- Greetings with tap buttons (*See what's in stock*, *Track my order*, *Talk to a person*), and thanks.
- Stock, prices, colours, sizes, alternatives when something is sold out, and Ghanaian casual phrasing ("u get black hoody for XL?").
- Size advice from a chest measurement, using the website's size chart. No AI needed.
- Basket, delivery town (with confirm buttons or a pick list), landmark, name, and the customer's own WhatsApp number offered for delivery calls. Then a priced summary with *Yes, place it* / *Change something*, handed to you to take payment.
- Order status by RD number, shown only to the phone number on that order.
- Voice notes (Kapso transcript), photo captions and location pins. Photos without words get a polite request to describe them.
- **When every AI provider fails or is slow (30 s budget)**, customers still get an accurate answer built from live stock, and you get an alert.
- Complaints, refunds, exchanges, wrong, late or damaged orders and payment problems go straight to an admin, with no AI call: *"I've connected you to an admin. They'll attend to you within a few minutes 🙏"* (change it with `/set handoff`).
- It talks like a person: no dashes, no bullet points, no "Certainly!" or "As an AI". The one to three things that matter (price, total, order number) are in **bold**. It only talks about REDOX DESIGNX and politely steers anything else back to the shop. If someone sincerely asks whether it is a bot, it says so honestly.
- **Saves AI credits:** prices, stock, sizes, browsing, tracking and anything you have taught it are answered instantly without the AI. When the AI is needed it gets only the best-matching products, your relevant notes, the customer's memory and the last 10 messages. The catalogue is downloaded at most once a minute (`STORE_CACHE_SECONDS`).

The bot never takes payment, gives bank or MoMo details, offers discounts or claims an order is placed. A person always finishes checkout.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Customers' messages get no reply | `npm run kapso:check`. "None" under webhooks: run the bot (Render or `dev:whatsapp`) or `npm run kapso:register`. |
| `Signature rejected` in logs | `KAPSO_WEBHOOK_SECRET` differs between the bot and the Kapso webhook. Run `npm run kapso:register` to set it again. |
| "has not messaged in the last 24 hours" | The customer must message first (see the 24-hour rule). |
| "no active sandbox session" | Join the sandbox again (step 1). Codes expire after 15 minutes. |
| `Telegram ... (409)` | Two copies of the bot poll Telegram. Stop one. |
| `[AI] ... AI_DAILY_QUOTA / AI_AUTH` | Check that provider's key or quota. `/ai` in Telegram shows each provider's last result. |
| `npm run kapso:recent` | Shows the last messages Kapso itself saw, to tell a Kapso problem from a bot problem. |

## All WhatsApp settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `KAPSO_ENABLED` | `false` | Turns the WhatsApp bot on. |
| `KAPSO_TEST_FROM` | empty | Comma-separated numbers. If set, the bot answers only these (for private testing). |
| `KAPSO_WEBHOOK_URL` | Render URL | Public `https://.../webhooks/kapso` address. |
| `KAPSO_AUTO_WEBHOOK` | `true` | Register the webhook on start. |
| `KAPSO_DEBOUNCE_MS` | `1500` | How long to wait for more quick messages before answering. |
| `KAPSO_MEMORY_DAYS` | `7` | How long a customer's chat is remembered. |
| `KAPSO_HANDOFF_HOURS` | `12` | Quiet hours after which a staff-handled chat returns to the bot. |
| `WHATSAPP_AI_BUDGET_MS` | `30000` | Longest wait for the AI before answering from live stock. |
| `KAPSO_BASE_URL` | `https://api.kapso.ai` | Kapso API address. |

Chats are stored in the SQLite file and contain customer data. Restrict access to the disk and backups. Messages are sent to the configured AI providers to produce replies.

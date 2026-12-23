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

On Render, Telegram runs in **webhook mode** (`/telegram/webhook`, secured with a secret made from `STORE_BOT_SECRET`): every tap reaches the bot even when the free plan has put it to sleep, because Telegram's call wakes it (the first tap after a sleep can take up to a minute). On a computer it polls instead, and refuses to start while Render owns the webhook, so a local copy never steals your taps. `TELEGRAM_MODE=webhook|polling` overrides the choice. The panel's state (alert links, chats you are preparing) is saved in the database as well, so restarts lose nothing.

## 3. Daily use from Telegram: buttons

Send `/start` once. Four buttons stay under the message box: **💬 Chats** (customers who need you), **🛒 Orders & drafts** (orders and baskets in WhatsApp chats), **🔎 Find a number**, **☰ Menu** (website orders, sales and low stock, bot questions, teaching, status, bot on/off).

**Open any customer by sending their number** (0241234567, +233 24 123 4567, …). Their card shows what the chat is waiting for, any order, how long WhatsApp still lets you write (24 hours after their last message) and the last messages, with buttons:

| Button | What happens |
| --- | --- |
| 🤖 Bot, take over | The bot handles this chat again and answers right away whatever they sent that no one answered (voice notes and photos it could not read are tried again). The card updates with its reply. |
| ✍️ Reply myself | Your next message goes to the customer as the shop. |
| 🧠 Tell the bot what to say | Type an instruction ("tell her the black hoodie is back in L"); the bot writes the message in the shop's voice, you check it, then **Send it**. |
| 👋 Follow up | The bot writes a follow-up from where the chat stopped, for you to send. |
| 💳 Send payment details | Your saved payment details (Bot → Teach → Payment details), with the total when there is an order. |
| 👍 Approve | The order waiting for your go-ahead gets its payment details. |
| ✅ Payment received | Choose MTN, Telecel, AT, bank or cash: the order is created as paid and the customer gets their order number. |
| ❌ Cancel order | With a message to the customer, or without. |
| ⏸ Pause bot | The bot stays quiet in this chat until you tap 🤖 Bot, take over. |

Alerts come with the same buttons (👀 Open chat, 🤖 Bot, take over, ✅ Payment received, ✍️ Reply). Replying to an alert or a card still answers that customer.

The old commands keep working:

| You do | What happens |
| --- | --- |
| Reply to a WhatsApp alert | Your text goes to that customer. The bot reads it and keeps answering alongside you. |
| `/wasay 233XXXXXXXXX message` | Same, without an alert to reply to. |
| `/wabot 233XXXXXXXXX` | The bot attends to that customer again. (The team's attention on a chat also ends by itself after 12 quiet hours, `KAPSO_HANDOFF_HOURS`; a stop never does.) |
| `/wahold 233XXXXXXXXX` | Stops the bot attending to that customer until `/wabot`. The same as **⛔ Stop attending** on their card. |
| `/wa` | Recent chats: 🤖 bot, 🙋 with staff, 🛒 order to finish, ⚠️ delivery issue. |
| `/wa 233XXXXXXXXX` then `/draft` | Opens the chat here to prepare and save the order with the usual payment buttons. |
| `/wastatus` | Numbers, last webhook, last delivery problem. |

You get an alert when a customer asks for a person, confirms an order (with the summary), when a reply cannot be delivered, or when the AI is down (at most every 30 minutes).

**Say who in your own words.** Type "attend to @yaw_demo", "attend to Ama, offer her 45 each", "attend to 0241234567" or "stop attending to Ama" in Telegram. One clear match is done at once (words after the person become the instructions for them); several are offered as buttons. Names are the ones people chose on WhatsApp, not the ones saved on your phone.

**People with a hidden number.** Someone with a WhatsApp username can hide their number. WhatsApp then gives the bot an ID (`GH.…`) instead, and the bot reads, lists and answers them by it. The list is also read from Kapso at start and when you open it, so people who wrote while the bot was down are there too.

**Chats the bot is not attending to** (it is off, or you stopped it for them) do not send every message to Telegram. The bot gives the team 2 minutes to answer (10 if someone on the team wrote to that person in the last 10 minutes; `KAPSO_ALERT_WAIT_MINUTES` changes the 2). If nobody has, it reads the chat and alerts you only when it is 🔴 urgent (a complaint, a payment, someone asking for a person) or 🛍 someone wants to buy, with buttons to let the bot attend or to reply yourself. The same person is not reported again for the same thing for 3 hours, unless the team answers and they come back.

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

**Who it attends to (🤖 Bot control in Telegram).** *Pause completely* sends nothing to anyone, not even in chats it was handling. *🎯 Choose who it attends to* lists the recent chats: tap a name to give the bot access (✅), tap again to take it back, or send a number that is not on the list. Everyone else is left alone, and it starts with whatever that person already asked. *⛔ Stop attending* keeps it away from one person while it serves the rest, for as long as you like. These are saved in the database, so restarts and deploys never change them; if the database can't be reached at a restart, the bot stays off.

**Instructions for one person.** *📌 Give the bot instructions* on a customer's card ("Wholesale buyer, GHS 45 each from 20 pieces, ask me if he wants less"). The bot follows them with that person only until you change them. Orders from someone with instructions always wait for your go-ahead, because the website's total doesn't include a special price.

**When the bot asks you.** A ❓ message is a question from the bot. Reply to it in your own shorthand; the bot tells the customer in its own words and carries on.

**Training.** When the bot can't answer, it asks **every** admin (❓), and saves the question when that is switched on. Then either:

- reply to the ❓ message in Telegram: the bot tells the customer, then asks *Save this as the answer?*; or
- `/questions` lists them, and `/answer N your answer` replies to everyone still waiting **and** teaches the bot. Next time the same question gets your answer instantly, with no AI call.

**Customer memory.** The bot remembers each customer's name, sizes, colours, towns, what they liked and past orders, and keeps a short summary of older chats (one small AI call per dozen messages). Recent messages stay word for word. `/customer 233XXXXXXXXX` shows it, `/note 233XXXXXXXXX prefers pickup` adds a note the bot will use, `/forgetcustomer 233XXXXXXXXX` erases it.

**Full control:**

| You send | What happens |
| --- | --- |
| `/bot` | Status of everything: on or off, database, notes, open questions, who is waiting, AI. |
| `/control` (or **🤖 Bot control**) | Who the bot attends to: everyone, only the numbers you tag, or nobody. Also who it never attends to. |
| `/bot off` / `/bot on` | Off: the bot sends nothing to anyone. On: everyone, except people you stopped. |
| `/settings`, `/set handoff …` | The message customers get when the bot calls a person. |
| `/set reminder 10` | Admins are reminded once if a waiting customer has no answer after 10 minutes (`0` = off). |
| `/set style call customers boss, light Pidgin` | Extra guidance for how the bot talks. |
| `/set learn off` | Stop saving training questions. |

**Website tools from Telegram** (admins only; changes always ask you to press **Confirm**): `/orders`, `/orders pending`, `/orders today`, `/sales today|week|month`, `/lowstock`, `/ship 123`, `/setstatus 123 delivered`, `/stock productslug black L 12`. You can also just ask in words ("how much did we sell this week?", "mark RD-123 as shipped").

## 5. The admin panel: Bot section

On the website's admin page, open **Bot** (it shows a red count when something waits for you). Everything here works from a phone too.

| Tab | What you do there |
| --- | --- |
| **Inbox** | New WhatsApp orders, payments to confirm, customers who asked for a person, and questions the bot couldn't answer. Orders go: **Give the go-ahead** (sends the total and your payment details) → the customer pays and sends a screenshot → **Payment received** (pick MoMo, bank or cash) creates the paid order, gives it its order number and messages the customer with the tracking link. **Reply** answers on WhatsApp; **Done, bot takes over** hands the chat back. Answering a question teaches the bot and can send the answer to everyone still waiting. |
| **Teach** | Your MoMo numbers (with network and account name), bank account, payment instructions, and shop facts (hours, delivery times, returns, custom printing, socials). The bot gives customers these payment details word for word and **never any other number**: if an AI reply contains a number you didn't save, the bot sends your saved details or calls you instead. Also add, pin, edit or remove the notes the bot knows. |
| **Learning** | Progress of learning from past chats, answers it learned waiting for your approval (approve, edit or reject), and what it knows from your sales. |
| **Settings** | Bot on/off, whether you approve each order or the bot sends payment details at once, saving unanswered questions, the hand-off and style wording, reminders, and the connection status. |

**How it connects.** The website reads and writes the bot's `bot_` tables in the shared Neon database, so teaching works even while the bot is off. Sending WhatsApp messages from the panel goes to the bot itself, signed with `STORE_BOT_SECRET` (it must be the same on the website and the bot). The bot tells the website its address when it starts: `BOT_PUBLIC_URL`, else the webhook address (Render or your tunnel). Set `BOT_URL` on the website only to override that.

**How it learns, bit by bit.** Every `LEARN_EVERY_MS` (5 minutes) it studies `LEARN_BATCH` (2) finished chats where your team replied, starting with the ones with the most staff answers, and picks out answers worth reusing. It remembers where it stopped in each chat, so old chats are read once and new messages later. It never studies while a customer is chatting. Once a day it also reads your paid orders of the last 90 days (best sellers, popular sizes and colours, pickup or delivery). Choose in Learning whether learned answers wait for your review (default), are used at once, or learning from chats is off.

## What the bot handles by itself

- Several quick messages in a row get **one** combined answer.
- Greetings with tap buttons (*See what's in stock*, *Place an order*, *Talk to a person*), and thanks. Tracking still works by sending an RD number or the word *track*.
- *Place an order*: the bot asks for item, colour, size and quantity (and links the website shop for instant MoMo/card payment), prices the basket, then offers *Deliver to me* / *Pick up at store*. Store pickup uses the store name, address and map link from the website's delivery settings, and only shows when pickup is switched on there.
- Stock, prices, colours, sizes, alternatives when something is sold out, and Ghanaian casual phrasing ("u get black hoody for XL?").
- Size advice from a chest measurement, using the website's size chart. No AI needed.
- Basket, delivery town (with confirm buttons or a pick list), landmark, name, and the customer's own WhatsApp number offered for delivery calls. Then a priced summary with *Yes, place it* / *Change something*. The order lands in the admin panel's Inbox for your go-ahead, or, with orders set to *Send payment details at once*, the bot sends your payment details itself and tells you when the customer says they've paid.
- **Order status by order number, for anyone**: whoever sends an order number (`RD-1042`, `rd 1042`, `#RD1042`, "order number: RD-1042", or just `1042` after the bot asks) gets that order's status, whatever WhatsApp number they write from. They see what the website's tracking page shows for that number: status (received, being prepared, on its way, ready to collect, delivered), the items, delivery or pickup, payment and total, plus the tracking link. Never the customer's name, phone, email or address. "Where is my order?" asks for the number instead of calling the team; a complaint that comes with a number gets the status and goes to the team.
- **Voice notes and photos, read by our own AI** (not Kapso): the bot downloads the file and a Gemini model on a second ModelFlare key (`MODELFLARE_MEDIA_KEY`) listens or looks. A voice note becomes what the customer said, in plain English, with our product names spelled right (English, Pidgin, Twi, Ga, Ewe or a mix), and is answered like a typed message. A photo is matched to the live catalogue: a clear match is answered directly ("That's our Summer Patch Tee"); look-alikes such as the plain tees in different weights make the bot ask which one; a payment screenshot while an order waits for payment gets the thanks and its amount and reference go to you; any other payment screenshot goes to the team. The chat shows *(voice note)* and *(photo)* so you can see how each message came. Two models race (`MODELFLARE_MEDIA_MODEL`, then `MODELFLARE_MEDIA_BACKUP` when the first is slow or fails), up to 5 tries; a voice note or photo usually takes 10 to 30 seconds. Videos and documents go to the team. Kapso's own transcript is used only if our AI could not make a voice note out.
- **Never "send it again"**: when there is nothing helpful to say (a voice note no one can make out, a photo that would not download, the AI still failing after 5 tries, the website not answering an order lookup), the bot says nothing to the customer. It alerts you and opens an inbox item, stays quiet in that chat, and attends to the customer again as soon as anyone on the team replies (from the phone or the admin panel). If nobody has replied within `KAPSO_TEAM_WAIT_MINUTES` (30), it carries on by itself rather than leave the customer waiting.
- **Follows what you tell it in the chat**: while a WhatsApp order waits in a chat, write *"Payment received, you can create the order now"* (or "money received on MTN", "bank transfer received", "create the order") from the phone or the admin panel, and the bot does what **Payment received** in the admin panel does: it creates the paid order on the website, sends the customer their order number and tracking link (plus the SMS), closes the inbox item, tells you it's done, and goes back to attending the customer. It counts it as MoMo on the shop's network unless you say bank, cash or another network. *"Send them the payment details"* or *"order approved"* gives the go-ahead: the bot sends your payment details and waits for the payment. Typos and short forms count too ("recieved", "reeived", "rcvd", "Received, thanks boss"), and so do the WhatsApp Business app's quick replies, even when they go out seconds after the customer's message. A bare *"Confirmed ✅"* means the payment while one is awaited, otherwise the go-ahead; *"Go ahead"* or *"approved"* only ever means the go-ahead, never "paid". "Not received yet", "once payment is received…" and questions are never taken as instructions. It never gets stuck: if the order was never saved to the inbox, the bot saves it first; if the website is slow to wake, it tries again (the order is never made twice); if the website refuses, or the chat has no order the bot put together, you get an alert saying so and nothing is cleared.
- Location pins and photo captions.
- **One AI, retried**: with `AI_PROVIDER=modelflare` only ModelFlare is used. A slow, busy or failed call is tried again (up to `AI_ATTEMPTS`, 5 times) within `WHATSAPP_AI_BUDGET_MS`; a busy signal waits as long as ModelFlare asks. When the second ModelFlare key is set (`MODELFLARE_MEDIA_KEY`), a fast Gemini model on it (`MODELFLARE_BACKUP_MODEL`, gemini-3.5-flash-lite) also answers whenever the main model is slow (after `AI_HEDGE_MS`, 6 s) or failing, and the first good answer wins, so a slow DeepSeek no longer leaves customers waiting. With several AIs (`claude` or `gemini`), the next one is asked as well after `AI_HEDGE_MS` and the first good answer wins.
- **It never forgets a chat**: every chat is also saved in the database (`bot_chats`), so a restart, a deploy or a host without a disk brings it straight back. A chat the bot has no record of is read back from WhatsApp (Kapso) once, including what staff typed on the phone, so it continues instead of starting over.
- **When the AI fails after every retry**, a stock question still gets an accurate answer built from live stock; anything else waits quietly for the team (see *Never "send it again"*).
- Complaints, refunds, exchanges, wrong, late or damaged orders and payment problems go straight to an admin, with no AI call: *"I've connected you to an admin. They'll attend to you within a few minutes 🙏"* (change it with `/set handoff`).
- It talks like a person: no dashes, no bullet points, no "Certainly!" or "As an AI". The one to three things that matter (price, total, order number) are in **bold**. It only talks about REDOX DESIGNX and politely steers anything else back to the shop. If someone sincerely asks whether it is a bot, it says so honestly.
- **Saves AI credits:** prices, stock, sizes, browsing, tracking and anything you have taught it are answered instantly without the AI. When the AI is needed it gets only the best-matching products, your relevant notes, the customer's memory and the last 24 messages (older ones arrive summarised). Shop facts and policies sit at the start of the prompt so ModelFlare can reuse them from its cache. The catalogue is downloaded at most once a minute (`STORE_CACHE_SECONDS`).

The bot only ever gives the payment details saved in Bot → Teach. It never confirms a payment, offers discounts or creates a paid order: a person checks the money arrived and presses **Payment received**.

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
| `KAPSO_DEBOUNCE_MS` | `1000` | How long to wait for more quick messages before answering. |
| `KAPSO_MEMORY_DAYS` | `7` | How long a customer's chat is remembered. |
| `KAPSO_HANDOFF_HOURS` | `12` | Quiet hours after which a chat the team was attending (or paused) is closed for them. |
| `KAPSO_TYPING_MS` | `40` | "Typing…" time per character before a reply goes (2 to 9 seconds in all), so answers arrive at a person's pace. `0` = at once. |
| `KAPSO_BUTTONS` | `false` | `true` puts tap buttons under WhatsApp messages again. Off, the bot writes plain messages like a person. |
| `KAPSO_STAFF_WAIT_MS` | `20000` | While a team member is chatting with a customer (wrote in the last 5 minutes), how long the bot lets them answer a new message first. `0` = the bot answers at once. |
| `WHATSAPP_AI_BUDGET_MS` | `60000` | Longest a customer waits for the AI, retries included. After that: an answer from live stock, or a quiet wait for the team. |
| `AI_ATTEMPTS` | `5` | Tries per message when ModelFlare is the only AI. |
| `MODELFLARE_BACKUP_MODEL` | `gemini-3.5-flash-lite` | Text model on the second ModelFlare key that answers when the main one is slow. `off` = none. |
| `KAPSO_TEAM_WAIT_MINUTES` | `30` | When the bot is waiting for the team (nothing helpful to say), how long before it carries on by itself if nobody replies. |
| `MODELFLARE_MEDIA_KEY` | empty | Second ModelFlare key, for voice notes and photos. Empty = voice notes and photos go to the team. |
| `MODELFLARE_MEDIA_MODEL` | `gemini-3.8-flash` | Model that listens to voice notes and looks at photos. |
| `MODELFLARE_MEDIA_BACKUP` | `gemini-3.5-flash-lite` | Second model, started when the first is slow or fails (empty = none). |
| `MEDIA_ATTEMPTS` / `MEDIA_BUDGET_MS` | `5` / `120000` | Tries per voice note or photo, and the most time they may take together. |
| `AI_HEDGE_MS` | `6000` | After this long without an answer, the next AI is asked as well (`0` = one at a time). |
| `AI_TIMEOUT_MS` | `15000` | Longest a single AI call may take. |
| `AI_PROVIDER` | `gemini` | `modelflare` = ModelFlare only. |
| `MODELFLARE_REASONING` | `minimal` | ModelFlare thinking effort; `off` = its default (slower, more tokens). |
| `KAPSO_BASE_URL` | `https://api.kapso.ai` | Kapso API address. |
| `LEARN_EVERY_MS` | `300000` | How often the bot studies a few finished chats (minimum 1 minute). |
| `LEARN_BATCH` | `2` | Chats studied per step (1 to 5). |
| `BOT_PUBLIC_URL` | webhook address | Public address the admin panel uses to reach the bot. |

**The bot works alongside your team.** When the number is connected as a WhatsApp Business App number, staff can still answer from the phone, or with **Reply** in the admin panel. The bot never goes quiet for that: it reads what your team wrote and keeps answering the customer, staying consistent with them (it won't contradict a price, a promise or a decision). When the bot hands something to the team (a person asked for, a complaint, an order to check), they get the alert and the inbox item, and the bot keeps helping with everything else; the inbox item shows the whole conversation, bot replies included. To avoid double answers, while a team member is actively chatting (wrote in the last 5 minutes) the bot gives them `KAPSO_STAFF_WAIT_MS` (20 s) to answer a new message first; if they do, theirs stands. While an order waits for your go-ahead, payment details are only sent once you approve it. Only the switch in Bot control, or stopping it for that person, keeps the bot quiet. The app's own automatic messages (greeting, away message) never count as the team: a message that leaves within 8 seconds of the customer's, or the same longer text the app already sent to another customer, is treated as automatic. Turn the greeting and away messages off in the app anyway (Business tools), because the bot greets customers itself.

Chats are stored in the SQLite file and contain customer data. Restrict access to the disk and backups. Messages are sent to the configured AI providers to produce replies.

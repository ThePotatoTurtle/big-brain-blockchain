# Big Brain Blockchain

A shared expense ledger for a small group of friends. Nobody hands over cash. You log what you bought and who it was for, and the running balances work out who owes whom.

There's no blockchain in it. The name stuck from a group chat.

## How it works

Each transaction stores one row per person holding their net position, meaning what they paid minus what they owe. Those rows always add up to zero, so a balance is just a sum over them and the books can't quietly drift. Money is kept as integer minor units (cents, or whole yen), never floats.

## Features

**Entries.** Split an expense evenly, type in each person's share by hand, or use restaurant mode, which takes everyone's pre-tax subtotal and scales it up to the real total after tax and tip. Settlements are a straight transfer between two people. Negative amounts work for cashback rebates and refunds, and one expense can have more than one payer.

**Receipt scanning.** Photograph a receipt and Claude pulls out the line items, tax and total. Tick off who had what and it works out each share pro rata. If a number is smudged, torn off or otherwise unreadable, the scanner leaves that one field blank and says so at the top, so you fix that field and can trust the rest.

**Duplicate warning.** If a new expense has the same total as one already logged within a day of it (same ledger, same currency), or a settlement repeats the same payment between the same two people, the form shows the entry it matched and asks before adding it again. Edits never trigger it.

**Less typing.** The item field suggests places you've been before and ticks whoever was there last time. "Add again" on any main-ledger entry copies it into the form with today's date.

**Who's paying?** Tick who's at the table and it names the person furthest behind, with everyone's balance before and after the bill. If that feels too fair, there's a wheel: the further behind you are, the bigger your slice. The same panel can work out a short list of payments that would bring everyone to zero.

**Voice entry.** Hit the mic and say something like "paid ninety at the ramen place, split three ways". OpenRouter transcribes it, then Claude turns that into a date, an amount, people and a split. It matches misheard names against the group, asks who you are if you say "I", and warns about anything it wasn't sure of. It only fills the form in. You still check it and hit submit yourself.

**Trips.** A trip is its own sub-ledger with its own members, categories, payment methods and currencies. Spend in two currencies at once, convert the foreign balance at whatever rate you actually got, then move the result into the main ledger in one step. Trip configs are plain TypeScript files, so adding one is a copy and paste.

**Charts.** Balance history per person. There's a log scale option, because once someone is a few thousand ahead a linear axis squashes everyone else flat. The time machine under it replays everyone's balance from the first entry, or shows any date you drag it to.

**Stats.** Under History, pick a year and switch between amounts and expense counts. Pick a month, then a category to see those entries. The chart uses the latest year when All time is selected. Each year also has category awards. When both years are fully labelled, the comparison covers the same calendar dates in each. The home page shows what the group was doing this week in past years.

**Search and statements.** The transactions page can be searched by item or notes and filtered by person, type, category and date. Tap a name on the home page to see every entry that moved that person's balance, with a running total. Deleting an entry offers an undo for a few seconds. "Download CSV" exports whatever the filters show.

**Ask the ledger.** Type a question like "where do we eat the most?" and Claude answers it. Claude only picks what to look up. The adding is done in code and nothing it can call is able to change an entry.

**Categories.** New main-ledger expenses are labelled after saving using the name, notes, receipt details and labelled history. Tap the label to change or clear it. A category-only edit leaves amounts untouched and sends no notification. The full receipt is saved, including unassigned items. Assigned items determine the proportions used to split the bill. Ask the ledger can filter by an exact category or find expenses without one.

New expenses and full edits are confirmed before Discord delivery. Discord waits for automatic labelling when needed, shows the saved category alongside the trip name when applicable, and omits empty labels. Expense emails run independently after saving.

Uncategorised expenses count as spending. Currency Exchange and Paybacks affect balances only. Refunds reduce the relevant category. For old entries without saved shares, Stats, Ask and reviews estimate each person's split from the ledger lines. When more money moved than the recorded bill, the amount moved takes precedence for reporting. This leaves the original entry and all balances intact.

For top restaurants, multiple entries for one venue on one day count as one visit. A new venue can be named on its own line in the notes, e.g. `Venue: Example Cafe`. Known names and aliases live in `src/lib/category-stats.ts`. Closed trips keep the original transfer snapshot. The current category breakdown is shown when its currency totals reconcile with the snapshot.

**Discord.** Adds, edits and deletes all post to a webhook. Edits list what changed, and scanned receipts show their items. Anything over $100 also gets a balance chart rendered and attached as an image. On the 1st of each month a "month in review" card for the previous month goes out too, drawn as an image: total spent, where it went, biggest expense, biggest spender, balance changes and where everyone stands. On January 1 a "year in review" follows, with spending by month, the top restaurants, trips and a balance chart. Discord shrinks tall images, so the yearly one is posted as several same-size images, one per message, that read as one long card.

**Discord entry.** Use `/expense` to open a form, or choose its optional `text` field and describe the bill. Review the private split, edit it or cancel. Only confirmation writes an expense. [Set up the Discord app](#discord-expense-setup).

There's also file attachments on entries, a few colour themes, and the whole thing is built mobile first.

## Stack

Next.js 16 (App Router), React 19, TypeScript, Tailwind 4, Prisma 7 against Neon Postgres, Recharts, Vercel Blob. Claude and OpenRouter handle the AI parts. Hosted on Vercel.

## Environment variables

Set these in `.env` locally, and under **Vercel → Project → Settings → Environment Variables** for deploys.

| Variable | Used by | Notes |
|---|---|---|
| `DATABASE_URL` | Prisma | Neon pooled connection string |
| `DIRECT_DATABASE_URL` | Prisma | Neon direct connection, for migrations |
| `BLOB_READ_WRITE_TOKEN` | Receipt/attachment uploads | Vercel Blob |
| `RESEND_API_KEY` | Email | |
| `ANTHROPIC_API_KEY` | Receipt scanning, voice and Discord text parsing, categorisation, Ask the ledger | All call `claude-sonnet-5-6` |
| `OPENROUTER_API_KEY` | Voice entry (speech-to-text) | Transcription via `microsoft/mai-transcribe-2` |
| `DISCORD_WEBHOOK_URL` | Discord notifications, review cards | |
| `DISCORD_APPLICATION_ID`, `DISCORD_PUBLIC_KEY` | Optional Discord entry | From General Information in the new app |
| `DISCORD_GUILD_ID` | Discord server allowed to use `/expense` | Generated by `npm run discord:setup` |
| `CRON_SECRET` | Review cards | Optional. When set, only Vercel's cron can trigger a post |

Voice entry needs both `OPENROUTER_API_KEY` and `ANTHROPIC_API_KEY`, since transcribing and parsing are separate calls. Neither key reaches the browser. Both are read server side in the API routes only. Recorded audio stays in memory for the length of the request and is never written to Blob storage, the database, or the logs.

## Getting started

```bash
npm install
npx prisma generate
npm run dev
```

Then open [http://localhost:3000](http://localhost:3000).

## Discord expense setup

The existing notification webhook stays in place. A separate [Discord application](https://discord.com/developers/applications) receives slash commands on the same Vercel deployment. You need permission to manage the server and access to the ledger's production settings.

1. Choose **New Application** and name it **Big Brain Blockchain**. Under **Installation**, enable **Guild Install** and disable **User Install**. Under **Default Install Settings → Guild Install**, keep only `applications.commands` and save. No bot permissions or privileged intents are needed. Leave the interactions URL blank for now.
2. In [Discord desktop](https://support.discord.com/hc/en-us/articles/206346498-Where-can-I-find-my-User-Server-Message-ID), turn on **User Settings → Advanced → Developer Mode**. Right-click the server icon for **Copy Server ID**.
3. From the project root on your computer, run `npm run discord:setup` in an interactive terminal. Use **Application ID** and **Public Key** from **General Information** in the new application. Paste the server ID, open the printed invite link, and authorise the app on that server.
4. Check the server and database host shown by the wizard. Copy the new app's **OAuth2 → Client Secret** into the hidden prompt. If Discord only offers **Reset Secret**, generate it on the new app. The wizard uses the secret locally to obtain a short-lived registration token. It registers or updates only this app's server-specific `/expense` command, then creates the `DiscordDraft` table if missing using the existing database configuration. It never writes the secret to disk. Keep it out of Vercel and chat.
5. In **Vercel → Project → Settings → Environment Variables**, add the three printed lines for **Production**. Keep the existing webhook URL and Anthropic key. Deploy this version with the new variables. Use the stable production domain, with no redirects or login challenge on the endpoint.
6. Under **General Information → Interactions Endpoint URL**, enter `https://YOUR-PRODUCTION-DOMAIN/api/discord/interactions` and click **Save Changes**. Discord verifies the signed endpoint. If verification fails, check the deployed variables and domain. HTTP 503 means setup is incomplete. HTTP 401 on a signed request usually means the public key belongs to a different application.
7. Type `/expense`, open the form and try a made-up bill. **Submit** opens a private preview. Try **Edit**, then **Cancel**. Repeat with the optional **text** field, e.g. “Dinner 126.50 split with Henry and Danny”. Only **Confirm** or **Save anyway** saves to the real ledger and triggers normal notifications. If the command is missing, check the app installation and the channel's **Use Application Commands** permission.

The form uses today's Vancouver date. Text can also supply a date. An exact match between the sender's Discord display name and a ledger name prefills the payer. Otherwise, choose the payer on the form. If text needs your identity, a private dropdown asks for it. When no sender is identified, the selected payer is recorded as the creator. Choose **Everyone** for all seven people. Use the web app for receipts, trips, settlements, refunds, multiple payers or unequal shares. Text parsing uses Sonnet and can make mistakes. Check the names, amounts and date before confirming.

Everyone with command access in the configured server can add expenses, including future members. The endpoint verifies Discord signatures and checks the application and server. Only the Discord account that started a preview can edit, cancel or confirm it. Previews expire after 15 minutes. Saving or cancelling clears their contents immediately. Starting another preview removes expired rows.

## Testing the voice parser

Most of how voice entry behaves lives in a system prompt, where changing one line can quietly break something unrelated. There's an eval for that:

```bash
npm run voice-eval              # all 48 cases, about $0.20 in API calls
npm run voice-eval -- item      # just the item/notes and item/method groups
```

Run it after any change to `src/lib/voice/prompt.ts`. It exits non-zero if anything fails.

## Testing the receipt scanner

The scanner has the same problem: its judgement about what counts as unreadable lives in a prompt. This eval runs 18 made-up receipts through it, some clean and some with one damaged number, and checks that it flags the damaged field and nothing else.

```bash
npm run receipt-eval              # all cases, 3 runs each, about $0.60
npm run receipt-eval -- u0        # just the damaged receipts
npm run receipt-eval -- --real    # also scan real receipts already in the database
```

Run it after any change to `src/lib/receipt-scan.ts`. The receipt images are generated by `scripts/receipt-fixtures/generate.py`.

## Testing Ask the ledger

```bash
npm run ask-eval             # 25 questions about a made-up ledger with known answers
npm run ask-eval -- sushi    # just the questions containing "sushi"
```

Run it after any change to `src/lib/ask/`. It never touches the database.

## Testing the ledger

`npm test` runs offline checks for entry forms, split calculations, editing, filters, receipt notes, spending, review images and delivery. `npm run test:categories` runs just the category and review checks. `npm run category-eval` and `npm run ask-eval` use the configured model and bill API calls for synthetic cases.

## Checking and backing up the books

```bash
npm run ledger-check    # reads every entry and checks that it balances; changes nothing
```

`/api/export?format=json` downloads everything in the database as one file, without email addresses.

## Previewing review cards

Render local previews without sending anything to Discord.

```bash
npm run review-preview -- 2026-11
npm run review-preview -- 2026-12 2026 --closed
```

The images land in `review-previews/`, which is gitignored because they show real numbers. The look that actually gets posted is set by `REVIEW_CARD_STYLE` in `src/lib/discord.ts`.

`--closed` formats the current data as a completed period. The cron routes support `?dryRun=1` for JSON or `?dryRun=1&image=1&part=2` for a specific page. The response header `X-Review-Pages` gives the page count.

From February through December the monthly job runs on the first at 15:00 UTC. On January 1 a single job is scheduled for 07:05 UTC (00:05 in Vancouver). It reads the ledger once, posts December, waits for Discord to acknowledge it, then posts the year. An empty December is skipped. A failed or unconfirmed December blocks the annual post.

Delivery reports a status for each page. Rate limits and server errors retry only the affected page. A failed or unconfirmed page stops the sequence and returns HTTP 502. Check Discord first if the status is `unknown`. To resume, use the original period and the first missing page, e.g. `/api/cron/yearly-review?year=2026&startPage=4`. Explicit year requests send only the annual review. To retry December alone, use `/api/cron/monthly-digest?month=2026-12`. Replaying an entire job can resend pages that already arrived.

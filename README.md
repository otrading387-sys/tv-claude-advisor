# TradingView → Claude Trading Commentary Bot

Sends a TradingView alert to a small server, which asks Claude for brief
commentary on the alert, then emails you the result.

```
TradingView alert (webhook)
   → POST /webhook on this server
   → Claude API (commentary on the alert data)
   → Resend (email) → your inbox
```

**Important:** Claude here is generating commentary based only on the data
your TradingView alert sends it (ticker, price, indicator values, etc.). It
has no live chart access, no real-time market feed of its own, and is not a
licensed financial advisor. Treat the output as a second opinion to think
with, not a signal to blindly act on.

---

## 1. Prerequisites

- Node.js 18+ installed
- An [Anthropic API key](https://console.anthropic.com/)
- A [Resend](https://resend.com/) account (free tier is fine) and API key
  - You'll need to verify a sending domain, or use Resend's test domain for
    quick testing (check their docs for current limitations on the test domain)
- A TradingView account with alert access (Pro/Pro+/Premium plans support
  webhook alerts; check current TradingView plan requirements, as these
  change over time)
- Somewhere to host this server so TradingView's servers can reach it over
  the public internet (see Section 4 — your own laptop won't work since
  TradingView can't reach `localhost`)

## 2. Setup

```bash
cd tv-claude-advisor
npm install
cp .env.example .env
```

Edit `.env` and fill in:

| Variable | Description |
|---|---|
| `ANTHROPIC_API_KEY` | From console.anthropic.com |
| `CLAUDE_MODEL` | Defaults to `claude-sonnet-4-6` |
| `RESEND_API_KEY` | From resend.com dashboard |
| `EMAIL_FROM` | Must be on a domain verified in Resend |
| `EMAIL_TO` | Where you want commentary emailed |
| `WEBHOOK_SECRET` | Make up a long random string — this is your only protection against random internet traffic hitting your webhook and triggering emails/API spend |

Generate a random secret quickly:
```bash
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

## 3. Run locally (for testing)

```bash
npm start
```

Test it without TradingView first:

```bash
curl -X POST http://localhost:3000/webhook \
  -H "Content-Type: application/json" \
  -d '{
    "secret": "YOUR_WEBHOOK_SECRET",
    "ticker": "BTCUSD",
    "action": "buy",
    "price": 67250.5,
    "rsi": 71,
    "timeframe": "1h"
  }'
```

You should get an email within a few seconds.

## 4. Deploy somewhere TradingView can reach

TradingView's servers send the webhook from the internet, so this needs a
public URL. Easiest options:

- **Render / Railway / Fly.io** — free or cheap tiers, connect your GitHub
  repo, set the same env vars in their dashboard, deploy. They give you a
  public HTTPS URL automatically.
- **Your own VPS** — run with `pm2` or a systemd service so it stays alive,
  put it behind a reverse proxy (e.g. Caddy/nginx) for HTTPS.

Whichever you choose, you'll end up with a URL like:
`https://your-app.onrender.com/webhook`

TradingView requires **HTTPS** for webhook URLs — plain `http://` will be
rejected.

## 5. Configure the TradingView alert

1. Open your chart, set up your indicator/strategy condition as usual.
2. Click **Create Alert**.
3. Under **Notifications**, enable **Webhook URL** and paste your deployed
   URL (e.g. `https://your-app.onrender.com/webhook`).
4. In the **Message** box, send JSON so the server gets structured data.
   Example using TradingView's placeholders:

```json
{
  "secret": "YOUR_WEBHOOK_SECRET",
  "ticker": "{{ticker}}",
  "action": "buy",
  "price": "{{close}}",
  "timeframe": "{{interval}}",
  "note": "Fast EMA crossed above slow EMA"
}
```

   Swap `"action": "buy"` for whatever your alert condition represents, and
   feel free to add more fields (e.g. an RSI value via `{{plot("RSI")}}` if
   you've added that plot to your indicator) — anything in this JSON gets
   passed straight to Claude as context.

5. Save the alert. Next time it fires, you should get an email within
   seconds.

## 6. Notes & next steps

- **Rate/cost control:** every alert triggers one Claude API call and one
  email. If you have noisy alerts firing often, consider tightening your
  TradingView alert conditions rather than rate-limiting in code, so you
  don't miss real signals.
- **Security:** the webhook secret is a basic shared-secret check, not
  cryptographic auth. It's sufficient to stop random bots, not a determined
  attacker. Don't put anything destructive (like real trade execution)
  behind this without stronger auth (e.g. HMAC signing, IP allowlisting).
- **Swapping email providers:** all email logic is isolated in the
  `sendEmail()` function in `server.js` — replace its body to use
  SendGrid/SMTP/etc. without touching anything else.
- **Going further:** if you later want Claude's output to feed into actual
  order placement, that's a meaningfully bigger step (broker API auth,
  position sizing, error handling, idempotency so duplicate alerts don't
  double-fill) — best treated as a separate, carefully tested project rather
  than bolted onto this one.

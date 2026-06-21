require('dotenv').config();
const express = require('express');
const Anthropic = require('@anthropic-ai/sdk');
const { Resend } = require('resend');

const app = express();

// TradingView sends alerts as plain text OR JSON depending on how you set up
// the alert message. We accept both by parsing as text first, then trying JSON.
app.use(express.text({ type: '*/*', limit: '200kb' }));

// ---- Config / sanity checks -------------------------------------------------

const {
  ANTHROPIC_API_KEY,
  CLAUDE_MODEL = 'claude-sonnet-4-6',
  RESEND_API_KEY,
  EMAIL_FROM,
  EMAIL_TO,
  WEBHOOK_SECRET,
  PORT = 3000,
} = process.env;

function requireEnv(name, value) {
  if (!value) {
    console.error(`Missing required environment variable: ${name}`);
    process.exit(1);
  }
}

requireEnv('ANTHROPIC_API_KEY', ANTHROPIC_API_KEY);
requireEnv('RESEND_API_KEY', RESEND_API_KEY);
requireEnv('EMAIL_FROM', EMAIL_FROM);
requireEnv('EMAIL_TO', EMAIL_TO);
requireEnv('WEBHOOK_SECRET', WEBHOOK_SECRET);

const anthropic = new Anthropic({ apiKey: ANTHROPIC_API_KEY });
const resend = new Resend(RESEND_API_KEY);

// ---- Helpers -----------------------------------------------------------------

/**
 * TradingView alert messages can be:
 *  - Plain text, e.g. "BUY signal on {{ticker}} at {{close}}"
 *  - JSON, e.g. {"secret":"...", "ticker":"BTCUSD", "action":"buy", "price":67250.5, "rsi": 71}
 * We try JSON first; if that fails, we treat it as a plain string and look for
 * the secret as a substring (less secure, but works for simple text alerts).
 */
function parseAlertBody(rawBody) {
  try {
    const json = JSON.parse(rawBody);
    return { isJson: true, data: json, raw: rawBody };
  } catch (err) {
    return { isJson: false, data: null, raw: rawBody };
  }
}

function verifySecret(parsed) {
  if (parsed.isJson) {
    return parsed.data && parsed.data.secret === WEBHOOK_SECRET;
  }
  // Plain text fallback: secret must appear somewhere in the message.
  return typeof parsed.raw === 'string' && parsed.raw.includes(WEBHOOK_SECRET);
}

function buildPrompt(parsed) {
  const payloadDescription = parsed.isJson
    ? JSON.stringify(parsed.data, null, 2)
    : parsed.raw;

  return `You are giving brief, level-headed commentary on a trading alert that just fired on TradingView. You are not a licensed financial advisor and this is not financial advice -- the user understands this and just wants your read on the situation.

Here is the raw alert payload/message:
---
${payloadDescription}
---

In your response:
1. Briefly restate what the alert is signaling (ticker, direction, price/levels if present).
2. Give a short, grounded take: what this kind of signal typically suggests, and any caveats based on the data given (e.g. if RSI/volume/other fields are included and look extreme, overbought/oversold, conflicting, etc.).
3. Note 1-2 specific things worth checking before acting on it (e.g. broader trend, volume confirmation, news catalysts, position sizing/risk).
4. Keep it to a tight, scannable few short paragraphs or bullet points -- this is going into an email, not a report. No long preamble.

Be honest if the payload doesn't give you enough information to say much -- don't invent data you weren't given.`;
}

async function getClaudeCommentary(prompt) {
  const response = await anthropic.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 600,
    messages: [{ role: 'user', content: prompt }],
  });

  return response.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function sendEmail({ subject, alertSummary, commentary }) {
  const html = `
    <div style="font-family: -apple-system, Segoe UI, Roboto, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color:#1a1a1a;">TradingView Alert + Claude Commentary</h2>
      <div style="background:#f5f5f5; border-radius:8px; padding:12px 16px; margin-bottom:16px;">
        <pre style="white-space:pre-wrap; margin:0; font-size:13px; color:#444;">${escapeHtml(alertSummary)}</pre>
      </div>
      <h3 style="color:#1a1a1a;">Claude's take</h3>
      <div style="white-space:pre-wrap; font-size:15px; line-height:1.5; color:#222;">${escapeHtml(commentary)}</div>
      <hr style="margin-top:24px; border:none; border-top:1px solid #eee;" />
      <p style="font-size:12px; color:#888;">Automated message. Not financial advice.</p>
    </div>
  `;

  await resend.emails.send({
    from: EMAIL_FROM,
    to: EMAIL_TO,
    subject,
    html,
  });
}

// ---- Routes --------------------------------------------------------------

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.post('/webhook', async (req, res) => {
  const rawBody = req.body;
  const parsed = parseAlertBody(rawBody);

  if (!verifySecret(parsed)) {
    console.warn('Rejected webhook: invalid or missing secret');
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // Respond to TradingView immediately -- it expects a fast 200 and does not
  // wait around for slow responses. We do the Claude call + email afterwards.
  res.status(200).json({ received: true });

  try {
    const prompt = buildPrompt(parsed);
    const commentary = await getClaudeCommentary(prompt);

    const ticker =
      (parsed.isJson && (parsed.data.ticker || parsed.data.symbol)) || 'Alert';
    const action = (parsed.isJson && parsed.data.action) || '';
    const subject = `TradingView Alert: ${ticker}${action ? ' - ' + action : ''}`;

    await sendEmail({
      subject,
      alertSummary: parsed.isJson ? JSON.stringify(parsed.data, null, 2) : parsed.raw,
      commentary,
    });

    console.log(`Processed alert for ${ticker} and emailed commentary.`);
  } catch (err) {
    console.error('Error processing webhook:', err);
    // Best-effort failure notification so you know something broke.
    try {
      await sendEmail({
        subject: 'TradingView Advisor: processing error',
        alertSummary: parsed.raw,
        commentary: `The server received this alert but failed while generating commentary: ${err.message}`,
      });
    } catch (emailErr) {
      console.error('Also failed to send error notification email:', emailErr);
    }
  }
});

app.listen(PORT, () => {
  console.log(`TradingView -> Claude advisor server listening on port ${PORT}`);
});

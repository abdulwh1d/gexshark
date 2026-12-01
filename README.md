# GEXShark

Upload a screenshot of an options montage (NDX, QQQ, SPX or SPY). GEXShark reads every strike and turns open interest into gamma exposure levels on **NQ futures**. It labels each strike as a put wall, call wall or inflection point, finds the gamma flip, says whether to look for bounces or breaks, and lists this week's market-moving news.

Guests can scan right away. Accounts, with email verification, save scans and screenshots and let you reopen past trading days.

## How it works

| Piece | What it does |
|---|---|
| `index.html`, `styles.css`, `app.js` | The whole site. No build step. |
| `engine.js` | The GEX math, shared by the browser and the tests (Black-Scholes gamma, put-call-parity spot, IV from bid/ask, flip, walls, NQ conversion). |
| `api/scan.js` | Sends one screenshot to Claude (vision + JSON schema) and returns the rows. Rate-limited per guest IP, per account and globally. |
| `api/news.js`, `api/news-refresh.js` | This week's economic calendar, rebuilt every weekday morning by Vercel Cron with Claude web search. |
| `api/account.js` | Deletes an account, its scans and its screenshots. |
| `supabase/schema.sql` | Tables, row-level security, the private `montages` bucket and the usage counter. |

## Environment variables (Vercel → Settings → Environment Variables)

| Name | Secret? | Where to get it |
|---|---|---|
| `SUPABASE_URL` | no | Supabase → Project Settings → API |
| `SUPABASE_PUBLISHABLE_KEY` | no | Supabase → Project Settings → API Keys (`sb_publishable_…`) |
| `SUPABASE_SECRET_KEY` | **yes** | Supabase → Project Settings → API Keys (`sb_secret_…`) |
| `ANTHROPIC_API_KEY` | **yes** | platform.claude.com → API keys |

Optional settings are listed in `.env.example`. Mark secrets as **Sensitive** and never commit them.

## Supabase setup

1. Run `supabase/schema.sql` in the SQL editor.
2. Authentication → URL Configuration: set the Site URL to the live domain and add `https://<domain>/**` to Redirect URLs.
3. Authentication → Emails → SMTP: connect a sender (for example Resend). Supabase's built-in sender only emails your own team, so public sign-ups need this.

## Tests

```
npm test                 # engine + API (no network)
python3 test/e2e.py      # full site in Chrome with a fake API and fake Supabase
```

Not financial advice. See `terms.html`.

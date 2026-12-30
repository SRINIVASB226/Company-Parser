# Vibo

Paste a website link, get a company brief and its published contact details, then have Claude draft an email you can edit and send. Runs only on this computer and uses your logged-in Claude Code subscription.

    npm start        # http://localhost:4321
    npm test

On a new computer, first run `npm install`, `npx playwright install chromium-headless-shell`, and sign in with `claude`.

- `src/` React interface. `server/` Node backend: `scrape.js` reading sites, `claude.js` all Claude calls, `mail.js` sending, `db.js` storage.
- `server/scans.js` single and list scanning, `server/tasks.js` tasks given to Claude (it can scan, draft, set statuses and add notes, never send or delete), `shared/rules.js` link detection and the do-not-contact check.
- `server/followups.js` decides when follow-ups are due and drafts them (never sends). `server/replies.js` checks the inbox over IMAP, read-only. `shared/excel.js` reads links from .xlsx files.
- `data/email-rule.md` and `data/persona.md` guide every email Claude writes. Edit them in the app or any text editor.
- `server/auto.js` drafts emails for new leads and, only in automatic mode, sends them. `server/send.js` is the single place an email leaves the app.
- `data/outreach.db` holds your leads, sent emails, replies and email app password. Keep it private.
- Optional: `PORT=4400 npm start`, `CLAUDE_MODEL=opus npm start`.
- To make changes through a tunnel: `ALLOWED_ORIGIN=https://your-tunnel-address npm start`, with the tunnel sending the host header `127.0.0.1:4321`. Internet access is blocked until a password is set in Settings, and then needs that password. Forgotten it? Run `npm run reset-password`.
- For interface work, run `npm run server` and `npm run dev` side by side.

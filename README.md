# হিসাব খাতা (Hisab Khata): website + Cloudflare data store

- `public/index.html`: the app (design and functions unchanged). A small script at the very end adds the
  Android bridge and cloud sync; it only runs inside the Android app, so in a normal browser nothing changes.
- `worker.js`: Cloudflare Worker. `POST /api/data` saves/loads the data in KV (one daily safety copy, kept 30 days).
- `wrangler.jsonc`: Worker config. KV id is the same namespace as Feeling-urge (keys `hisab` and `b:DATE`, no clash).
  Use another KV namespace id here if you want it separate.

Deploy: Cloudflare builds from this repo by itself on every push (Workers & Pages, connected to GitHub).

One-time: Cloudflare, Workers & Pages, hisab-khata, Settings, Variables and secrets, add a **Secret** named `APP_KEY`
(30+ letters and numbers). Use the **same value** as the `APP_KEY` secret in the Android repo.

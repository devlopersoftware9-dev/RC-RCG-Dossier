# Playbook Dashboard

Department officers' task portal for RC / RCG (and Modiano, Aero): per-user logins, daily ticks,
**Delayed** tab for Weekly / Fortnightly / Monthly / Quarterly / Yearly tasks, company-wise and
branch-wise reports, performance-based fine. Built from the Audit Dossier Portal.

- Site: GitHub Pages from `/docs` (static, free).
- Data: Firebase (Spark, free) — Auth (Email/Password) + Firestore. Config in `docs/js/firebase-config.js`.
- Rules: `firestore.rules` (paste in Firebase console). Indexes: `firestore.indexes.json`.
- Nightly day close: `.github/workflows/close-day.yml` runs `tools/close-day.mjs` at 11:05 PM PKT
  (needs the repository secret `FIREBASE_SERVICE_ACCOUNT`).

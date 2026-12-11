# Trybit payment service, disabled

This scoped release installs only the payment service and one Caddy route. Trybit stays off: no `TRYBIT_*` setting exists in production, and the installer refuses to run if one appears. The owner adds the keys later under `docs/trybit.md`.

## What changes

- `dist-server/payments.js` in the payment image. The rest of the image, its dependencies and settings stay the same.
- Sources `server/crypto/store.ts` and `server/payments/{app,index,runtime,workers,trybit-provider,trybit}.ts` in `/opt/royal`.
- `deployment/Caddyfile`: one `handle /api/trybit/callback` block before the game fallback, then `caddy reload`.
- On start the payment service creates the empty `royal_payments.trybit_invoices` table.

The game host, games, modules, the shared ledger and all other services stay unchanged. The host form and the game backend route are a separate release (`trybit-host-20261211-v1`).

## Why a projection

The running payment program was built from commit `3e428397` (Telegram Stars release). Main has unpublished changes in the same import graph (`server/cors.ts`, game mathematics), so the bundle is not built from main. `payments-projection.json` lists every input of the bundle with its production commit, base hash and target hash. Only the seven files above carry patches or are new. `prepare.mjs` rebuilds the unpatched projection and requires the exact running bytes (`11c7a567…`) before it builds the candidate. `test-prepare.mjs` checks the same thing locally.

## Steps

1. Upload `install.py` and `runtime-inventory.cjs` to a fresh `/opt/royal-releases/trybit-payments-20261211-v1`. Run `python3 install.py snapshot` (holds the three publication locks without waiting) and save the output locally as `before.json` in the task folder.
2. From a clean checkout of the main commit that contains this folder: `node deployment/releases/trybit-payments-20261211-v1/prepare.mjs <before.json> <empty folder>`. It checks that the commit is on `origin/main`, rebuilds the base, builds the candidate and writes the payload.
3. Upload the payload into the same server folder and run `python3 install.py release`. Exit code 75 means another publication holds a lock: keep the payload and retry later.

The installer freezes the state, saves the changed sources and the Caddyfile, tags `royal-payments:before-trybit-payments-20261211-v1`, makes a bounded `pg_dump` of `royal_payments`, builds the candidate image, checks its complete file list (only `payments.js` differs), holds the financial lease, recreates only `payments` and reloads Caddy. A failure writes `recovery-required.json`. Never restore the database over accepted payments.

## After installation

- `POST /api/trybit/callback` reaches the payment service and refuses an unsigned body.
- The payment service is healthy, the game image is unchanged, free space is at least 5 GiB.
- Record the commit, image and backup hashes in `deployment/SERVER.md` and push.

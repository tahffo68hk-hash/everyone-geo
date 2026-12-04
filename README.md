# GeoLens

Local workbench that records how AI answers mention a brand and keeps the raw response. Reported rates are observations, not a lift claim. This repository is not a hosted multi-channel poster.

Run it with Node 24 and pnpm 10+: `pnpm install`, `docker compose up -d`, `pnpm --filter @geo/database migrate`, `pnpm --filter @geo/database db:seed`, `pnpm dev`. The workbench is http://localhost:3000/app. Do not commit `.env`.

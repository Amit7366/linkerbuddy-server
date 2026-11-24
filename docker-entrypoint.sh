#!/bin/sh
set -e

# Keep db push until 20261121000000_baseline is marked applied on the live
# database (npm run db:baseline). Do not switch this to migrate deploy before that.
# Fresh databases and the resolve steps are documented in README.md.
echo "Syncing Prisma schema..."
npx prisma db push --skip-generate

echo "Starting API..."
exec node dist/server.js

# linkerbuddy-server

## Database migrations

The current schema is versioned as `prisma/migrations/20261121000000_baseline`. That migration does not change models. It records the schema that `prisma db push` already created.

`server/docker-entrypoint.sh` still runs `prisma db push`. Leave it that way until the live database has been baselined. Switching the entrypoint to `migrate deploy` before that would try to create tables that already exist.

New tables after this baseline should be a new migration (`npm run db:migrate` against a shadow database), then `npm run db:migrate:deploy`. Do not rely on `db push` alone for those changes.

### Fresh database

Use this when the database is empty:

```bash
npm run db:migrate:deploy
```

That applies `20261121000000_baseline` and creates every current table.

### Database that already matches `schema.prisma`

Use this when the database was created or updated with `db push` and already has the tables. Take a backup first. This command writes a row to `_prisma_migrations` and does not run the SQL, so existing rows stay in place:

```bash
npm run db:baseline
npm run db:migrate:status
```

`db:baseline` is `prisma migrate resolve --applied 20261121000000_baseline`. Run it once per existing database. If the baseline is already recorded, Prisma refuses to apply it again.

After the live database reports the baseline as applied, a later change can point the container entrypoint at `npm run db:migrate:deploy`. Do not make that switch in the same step as the first baseline.

# Saved data and upgrades

Hydra updates itself, so any released build may open data from any earlier one, skipping versions in between. It must never damage data from a later one.

| Data | Format | Upgraded by |
| --- | --- | --- |
| Workspaces, tabs, folders, favorites, bookmarks | Versioned snapshot in the shell's IndexedDB | `packages/browser/ui/model.ts` |
| Conversations, whiteboards, Factory tasks | HyDB stores | `server/migrations` in `agents`, `whiteboard`, `factory` |
| Installed apps | HyDB stores | Each app; see [App Kit](../../app-kit/README.md) |
| Chromium profile | Chromium's own | Chromium, forwards only |

## Changing the snapshot

Any change to the saved shape, even one optional field, needs all of these. An older Hydra drops fields it does not know when it next saves, so it has to see a higher version.

1. Raise `SNAPSHOT_VERSION`, keep the old schema and add the migration to `migrateSnapshot`.
2. Add a fixture of the **previous** version to `tests/fixtures/snapshots.json`. Never edit an existing one.
3. Update the pinned shape in `tests/snapshot-migrations.test.ts`.

The first write after an upgrade keeps the original as `profile-backup-v<version>` in the same transaction. A snapshot from a newer version is refused and never overwritten.

## Changing a HyDB store

Migrations are **append-only**. Once released, never edit, reorder or remove one: HyDB recognizes a database by the fingerprint of its schema, so users' data would stop matching.

1. Add a migration to the end of the list. Write its tables and indexes out in full; never refer to the live tables, whose shape will change later. Code called by a `data` step must keep accepting the old data.
2. Append its ID and fingerprint to `released` in the package's `tests/store-history.test.*`, and add rows for new tables. The test rebuilds a database at every migration and upgrades each to the current version.

`openMigratedStorage` (`packages/app-kit/server/storage.ts`) records applied migrations in `lmdb.migrations.json`. Before new ones run it clones the closed database to `lmdb.backup`, which costs little space on APFS and replaces the previous backup. After a failed migration the original stays in `lmdb.backup-pending` until a retry succeeds. A store from a newer Hydra is refused, unchanged.

To restore a backup, quit Hydra, move `lmdb` and `lmdb.migrations.json` aside and rename `lmdb.backup` to `lmdb`. Changes since the upgrade are lost.

## Older builds

A release records its build number in `Hydra Version` in the user data folder. An older release refuses that folder before Chromium reads it, and offers **Download Latest** or **Quit** (patch 0046). Without a record it compares Chromium's `Last Version`. Releases up to 0.1.2 predate this check and cannot be stopped; the snapshot and store checks do not exist there either. Development builds neither check nor record.

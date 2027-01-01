# Media restore playbook

[Services](services.md) · [Operations](operations.md) · [OpenBao](openbao.md)

This is the operator procedure for restoring the media stack from the
`my.media.backup` restic repository. Use the
[restore drill](services.md#media-state-backups) to rehearse the path against a
throwaway VM before relying on it. The automatic
`media-backup-restore.service` restores the **latest** snapshot; manual restic
commands are required when that snapshot is bad or OpenBao is unavailable.

## What the backup contains

- PostgreSQL dumps of `radarr`, `sonarr`, `prowlarr`, and `seerr`.
- Consistent SQLite copies of Jellyfin's `data/*.db`, plus Jellyfin config,
  metadata, and plugins.
- Decypharr's `db/` and `usenet/` state.
- Seerr's `settings.json`, the Radarr/Sonarr/Prowlarr config directories, and the
  `/data/media` and `/data/downloads` symlink trees.

It is **not** a media archive. The media paths are symlinks to Decypharr's
upstream releases; if the provider has expired the release, the library records
restore but playback still fails.

## Recovery kit

Keep these outside `teeny` and outside the repository:

- The B2 account ID, B2 application key, and restic repository password. They
  live in OpenBao at `kv/shared/media-backup/b2` (`account-id`,
  `application-key`) and `kv/shared/media-backup/restic` (`password`), with an
  offline backup in 1Password for when OpenBao is unavailable.
- A checkout of this repository, access to the deploy account or host console,
  the B2 bucket name and path, and the B2 account console.

Do not store the only copy of the B2 or restic credentials in OpenBao on
`teeny`. A complete wipe removes the OpenBao host too. If the offline 1Password
values and OpenBao are both lost, the repository is unreadable.

## Choose the path

| Situation                                                   | Procedure                                      |
| ----------------------------------------------------------- | ---------------------------------------------- |
| `teeny` is running but media state is lost or corrupted     | [In-place restore](#in-place-restore-on-teeny) |
| Replacing `teeny`                                           | [Replacement host](#replacement-host)          |
| Only a few files are needed                                 | [Partial restore](#partial-restore)            |
| The latest snapshot is bad or OpenBao cannot start the unit | [Manual restore](#manual-full-restore)         |

## Before any restore

The examples use `/root/media-recovery` on the target. Populate that root-only
directory from OpenBao (or copy the three values from 1Password if OpenBao is
unreachable):

```bash
umask 077
install -d -m 0700 /root/media-recovery
bao kv get -field=account-id kv/shared/media-backup/b2 > /root/media-recovery/b2-account-id
bao kv get -field=application-key kv/shared/media-backup/b2 > /root/media-recovery/b2-application-key
bao kv get -field=password kv/shared/media-backup/restic > /root/media-recovery/restic-password
```

If you extract on a trusted machine with a non-root account, use a protected
directory under your home and copy the three files to `/root/media-recovery` on
the target. Remove the directory after the restore.

1. Confirm the latest snapshot exists and is the one you expect. On a trusted
   machine or on the target with the recovery credentials:

   ```bash
   export RESTIC_REPOSITORY='b2:swillis-media-backups:teeny'
   export RESTIC_PASSWORD="$(cat /root/media-recovery/restic-password)"
   export B2_ACCOUNT_ID="$(cat /root/media-recovery/b2-account-id)"
   export B2_ACCOUNT_KEY="$(cat /root/media-recovery/b2-application-key)"
   nix shell nixpkgs#restic -c restic snapshots --host media-stack --tag media-stack
   ```

   The repository password and B2 values can be fetched from OpenBao or
   1Password, or copied from `teeny` before a rebuild. Keep them in a root-only
   directory and remove them afterwards.

2. Check the B2 download cap. A full restore downloads about 1.5 GiB. A cap or
   transaction limit produces `Class B` errors from B2 and the restore fails
   before changing the host.

3. Confirm the target has enough free disk for the restored state and
   PostgreSQL. The drill uses a 20 GiB disk; the current snapshot is about
   1.4 GiB / 9,000 files.

4. If the current host still has readable state you want to keep, take a fresh
   backup before restoring. Do not take a backup of a host whose database or
   media state is already corrupt just to have a "latest" snapshot.

5. Stop `media-backup.timer` before restoring and leave it stopped until the
   restored state is verified. A backup that runs after data loss can become
   the latest snapshot.

## In-place restore on teeny

Use this when `teeny` still boots and OpenBao provides the repository
credentials.

```bash
ssh teeny
sudo systemctl status media-backup.service
sudo systemctl list-timers media-backup.timer
sudo journalctl -u media-backup.service -n 50 --no-pager
```

Then stop the timer and start the restore unit:

```bash
sudo systemctl stop media-backup.timer
sudo systemctl start media-backup-restore.service
sudo systemctl status media-backup-restore.service
sudo journalctl -u media-backup-restore.service -n 100 --no-pager
sudo reboot
```

The unit stops Jellyfin, the three \*arr services, Seerr, and Decypharr; restores
the latest snapshot; recreates the PostgreSQL databases from the dumps; installs
the staged Jellyfin databases and Decypharr state with service ownership; and
starts the services. Reboot afterwards so `nixflix` reconciles setup units that
ran before the restore.

See [Verify the restore](#verify-the-restore). If the unit fails, read the
journal before retrying; the state may be partially restored.

## Replacement host

Follow the [remote deployment bootstrap](operations.md#remote-deployment) for
the new machine. Do not enable a second timer against the same repository path
while recovering: the automatic unit uses the `media-stack` host label and
would mix snapshots if both hosts back up to the same path.

### Deploy and restore

Deploy the same media host configuration with `my.media.backup` enabled and the
same repository. Use the approved deployment path:

```bash
nix run .#deploy -- .#teeny
```

Alternatively, on the host after its initial bootstrap:

```bash
sudo nixos-rebuild switch --flake .#teeny
```

Wait for `postgresql.service` and `postgresql-setup.service`, then run the
[in-place restore](#in-place-restore-on-teeny). On any replacement host, disable
its backup timer for the first deployment and leave it disabled until the
restore is verified:

```nix
systemd.timers.media-backup.wantedBy = lib.mkForce [ ];
```

A temporary target must stay disabled. The `media-backup` credentials live in
OpenBao under `kv/shared/media-backup/*`; a host such as `staging-vm` cannot
read them unless its policy in `terranix/openbao.nix` grants access, or you
provide temporary credential files outside the Nix store. After verification,
remove the override and redeploy.

## Manual full restore

Use this when the automatic service cannot start because OpenBao is
unavailable, or when you need a snapshot other than the latest. Run the restore
in a root shell on the target with the repository credentials available.

```bash
sudo -s
export RESTIC_REPOSITORY='b2:swillis-media-backups:teeny'
export RESTIC_PASSWORD="$(cat /root/media-recovery/restic-password)"
export B2_ACCOUNT_ID="$(cat /root/media-recovery/b2-account-id)"
export B2_ACCOUNT_KEY="$(cat /root/media-recovery/b2-application-key)"
nix shell nixpkgs#restic -c restic snapshots --host media-stack --tag media-stack
```

Stop the media services, then restore the snapshot's state. Replace
`SNAPSHOT_ID` with the ID from `restic snapshots`.

```bash
systemctl stop jellyfin radarr sonarr prowlarr seerr decypharr 2>/dev/null || true

nix shell nixpkgs#restic -c restic restore SNAPSHOT_ID \
  --target / \
  --include /run/media-backup \
  --include /var/lib/jellyfin \
  --include /var/lib/seerr \
  --include /var/lib/radarr \
  --include /var/lib/sonarr \
  --include /var/lib/prowlarr \
  --include /var/lib/decypharr \
  --include /data/media \
  --include /data/downloads
```

Install the consistent Jellyfin databases and Decypharr state with the same
ownership the service uses:

```bash
install -d -m 0755 -o jellyfin -g media /var/lib/jellyfin/data
for db in /run/media-backup/jellyfin/*.db; do
  [ -e "$db" ] || continue
  install -m 0640 -o jellyfin -g media "$db" /var/lib/jellyfin/data/
done

install -d -m 0750 -o decypharr -g media /var/lib/decypharr
rm -rf /var/lib/decypharr/db /var/lib/decypharr/usenet
for sub in db usenet; do
  [ -d "/run/media-backup/decypharr/$sub" ] || continue
  cp -a "/run/media-backup/decypharr/$sub" /var/lib/decypharr/
  chown -R decypharr:media "/var/lib/decypharr/$sub"
done
```

Recreate the PostgreSQL databases from the dumps. The `--role` option keeps
ownership aligned with the `ensureUsers` declarations:

```bash
nix shell nixpkgs#postgresql -c bash -c '
  for db in radarr sonarr prowlarr seerr; do
    runuser -u postgres -- dropdb --force --if-exists "$db"
    runuser -u postgres -- createdb --owner="$db" "$db"
    runuser -u postgres -- pg_restore \
      --dbname="$db" \
      --no-owner \
      --role="$db" \
      --exit-on-error \
      < "/run/media-backup/postgres/$db.dump"
  done
'
```

Start the services and reboot so `nixflix` reconciles its setup units:

```bash
systemctl start radarr sonarr prowlarr decypharr seerr jellyfin 2>/dev/null || true
reboot
```

The manual path does not run the `jellyfin-*` and `seerr-setup` reconciliation
units. The reboot lets `nixflix` run them; verify the result rather than
assuming they succeeded.

## Partial restore

To inspect or recover one application without stopping the whole stack, restore
to a temporary directory and copy only the required files:

```bash
nix shell nixpkgs#restic -c restic restore SNAPSHOT_ID \
  --target /tmp/media-partial \
  --include /var/lib/radarr
```

Stop the affected service before replacing its directory. Preserve ownership
and do not copy a live SQLite database from a running Jellyfin; use the staged
`.backup` copy under `/run/media-backup/jellyfin`.

## Verify the restore

Start with the services and the next backup:

```bash
systemctl status media-backup.timer media-backup.service
systemctl list-timers media-backup.timer
journalctl -u media-backup-restore.service -n 100 --no-pager
```

Check Jellyfin's database integrity and the service ownership:

```bash
nix shell nixpkgs#sqlite -c sqlite3 /var/lib/jellyfin/data/jellyfin.db \
  'PRAGMA integrity_check;'
nix shell nixpkgs#sqlite -c sqlite3 /var/lib/jellyfin/data/jellyfin.db \
  "SELECT count(*) FROM sqlite_master WHERE type = 'table';"
stat -c '%u:%g %n' /var/lib/jellyfin/data/jellyfin.db
```

The current snapshot should report `ok`, more than ten tables, and owner
`146:169`. Check the application databases and the key \*arr tables:

```bash
nix shell nixpkgs#postgresql -c bash -c '
  for db in radarr sonarr prowlarr seerr; do
    echo "$db: $(runuser -u postgres -- psql -d "$db" -tAc \
      "SELECT count(*) FROM information_schema.tables WHERE table_schema = '\''public'\''")"
  done
  runuser -u postgres -- psql -d radarr -tAc "SELECT count(*) FROM \"Movies\""
  runuser -u postgres -- psql -d sonarr -tAc "SELECT count(*) FROM \"Series\""
  runuser -u postgres -- psql -d prowlarr -tAc "SELECT count(*) FROM \"Indexers\""
'
```

Check the restored files and symlinks:

```bash
test -s /var/lib/radarr/config.xml
test -s /var/lib/sonarr/config.xml
test -s /var/lib/prowlarr/config.xml
test -s /var/lib/seerr/settings.json
test -s /var/lib/decypharr/db/entries.db
test -d /var/lib/decypharr/usenet/meta
find /data/media -type l -print -quit
systemctl status jellyfin radarr sonarr prowlarr seerr decypharr
```

Open Jellyfin and the \*arr/Seerr interfaces through the ingress and confirm the
library, indexers, and request queue are present. Then take a fresh backup and
confirm it succeeded:

```bash
systemctl start media-backup.service
systemctl show -p Result --value media-backup.service
journalctl -u media-backup.service -n 50 --no-pager
```

Do not run the fresh backup until the restored state is verified; otherwise it
replaces the recovery point with a bad snapshot.

## Failure modes and rollback

- **B2 `Class B` cap or transaction error:** raise the cap or wait for the
  billing period to reset, then rerun. The restore has not completed; inspect
  the unit before retrying.
- **Latest snapshot is bad:** use the manual path with an earlier snapshot ID.
  Retention keeps 7 daily, 4 weekly, and 6 monthly snapshots by default. Check
  Jellyfin integrity and the PostgreSQL tables before taking a new backup.
- **Jellyfin database integrity fails:** choose an earlier snapshot; do not
  overwrite the healthy database with a bad one.
- **PostgreSQL restore errors:** check database roles, ownership, and the
  `--role` values. The module creates the four databases and roles on first
  deployment; a bare PostgreSQL instance may not.
- **Symlinks resolve to missing media:** expected when the provider has expired
  the release. The backup restores the library metadata, not the bytes.
- **The wrong host's snapshot is restored:** the default host label is
  `media-stack`. Confirm the `--host` value and never point two active hosts at
  the same repository path with the same label.
- **A restore overwrote newer state:** stop, do not take a new backup, and
  restore the appropriate earlier snapshot with the manual path. The automatic
  service always uses `latest`.

## After recovery

- Remove temporary credential files and any recovered key copies from
  `$HOME/media-recovery` and `/tmp`.
- Rotate the B2 application key if it was exposed; update OpenBao
  (`kv/shared/media-backup/b2`), the offline 1Password backup, and the B2
  account.
- Re-enable the backup timer after verification if it was disabled.
- Confirm one clean backup exists after the restored state is verified.
- Record the recovery date and the snapshot used in the incident notes.

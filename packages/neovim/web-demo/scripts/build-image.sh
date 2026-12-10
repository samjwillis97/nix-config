#!/usr/bin/env bash
# DEPRECATED: superseded by nix/rootfs.nix, which builds the same erofs image
# reproducibly (label kwroot, lz4hc, fixed timestamps and UUID, all files
# root-owned) from the same substituted aarch64 closure. This script also boots
# to a root shell instead of nvim; the derivation's guest does the opposite.
# It stays only until flake.nix exposes packages.<sys>.nvim-web-demo-rootfs.
#
# Build the unkernel distro image (label kwroot) holding an aarch64 nvim+nixd+git
# closure taken from cache.nixos.org (never built locally), plus a busybox
# /bin/sh, terminfo and a kw-init that mounts the repo disk and gives the
# console a shell.
set -euo pipefail
cd "$(dirname "$0")/.."

IMG_DIR=${IMG_DIR:-$PWD/img}
STAGE=$IMG_DIR/root
REPO_ROOT=${REPO_ROOT:-$(git rev-parse --show-toplevel)}
FLAKE=git+file://$REPO_ROOT
OUT=$IMG_DIR/nvim.erofs

mkdir -p "$IMG_DIR"
if [ -d "$STAGE" ]; then
  chmod -R u+w "$STAGE"
  rm -rf "$STAGE"
fi
mkdir -p "$STAGE/nix/store"

# Substitute (never build) the aarch64 top-level paths.
nix build --impure --max-jobs 0 --no-link --print-out-paths \
  --expr "let f = builtins.getFlake \"$FLAKE\"; p = import f.inputs.unstable { system = \"aarch64-linux\"; };
          in [ p.neovim-unwrapped p.nixd p.gitMinimal p.ripgrep p.fd p.busybox p.ncurses
               p.vimPlugins.nvim-treesitter.builtGrammars.nix ]" > "$IMG_DIR/top.txt"

# Role -> store path, one eval per role (nix prints lists in dependency order).
role() {
  nix build --impure --max-jobs 0 --no-link --print-out-paths \
    --expr "let f = builtins.getFlake \"$FLAKE\"; p = import f.inputs.unstable { system = \"aarch64-linux\"; };
            in p.$1"
}

BB=$(role busybox)/bin/busybox
NVIM=$(role neovim-unwrapped)
NIXD=$(role nixd)
GIT=$(role gitMinimal)
RG=$(role ripgrep)
FD=$(role fd)
# ncurses has several outputs; the terminfo database is in `out`.
NCURSES=$(role ncurses | grep -E -- '-ncurses-[0-9.]+$' | head -1)
TSNIX=$(role vimPlugins.nvim-treesitter.builtGrammars.nix)

# Full runtime closure of those paths; copy each store path as nix/store/<name>.
nix path-info -r $(cat "$IMG_DIR/top.txt") | sort -u > "$IMG_DIR/closure.txt"
nix path-info -rS $(cat "$IMG_DIR/top.txt") > "$IMG_DIR/closure-sizes.txt"

while read -r p; do
  cp -a "$p" "$STAGE/nix/store/"
done < "$IMG_DIR/closure.txt"


# /bin: one busybox binary plus applet symlinks (busybox dispatches on argv[0]).
mkdir -p "$STAGE/bin"
cp "$BB" "$STAGE/bin/busybox"
for a in sh ash mount umount mountpoint mkdir ln ls cat dd df free ps top stty chmod chown chgrp \
         sleep date awk sed grep egrep tr head tail cut wc env id setsid find echo sync hostname \
         readlink stat test printf kill killall pgrep pkill poweroff reboot halt mknod mktemp \
         more less seq sort uniq xargs tee which du rm mv cp touch uname nproc dmesg sysctl \
         clear tty timeout watch vi diff dirname basename yes rev od hexdump strings true false \
         getty login su switch_root pivot_root tar gzip; do
  ln -sf busybox "$STAGE/bin/$a"
done

# Nix profiles' own binaries, on PATH.
mkdir -p "$STAGE/usr/bin"
for b in "$NVIM/bin/nvim" "$NIXD/bin/nixd" "$GIT/bin/git" "$RG/bin/rg" "$FD/bin/fd"; do
  ln -sf "$b" "$STAGE/usr/bin/$(basename "$b")"
done

# terminfo: nvim needs xterm-256color; a nix closure does not carry it.
mkdir -p "$STAGE/usr/share"
ln -sfn "$NCURSES/share/terminfo" "$STAGE/usr/share/terminfo"

# Directory skeleton the guest init expects.
mkdir -p "$STAGE"/{proc,sys,dev,run,tmp,mnt} \
         "$STAGE"/{root,home/user/nix-config} \
         "$STAGE/usr/local/sbin" "$STAGE/usr/lib" "$STAGE/etc/profile.d" \
         "$STAGE/var/tmp"

# unkernel's initramfs refuses an image without these two markers.
printf 'kwdemo\n' > "$STAGE/usr/lib/kw-distro"
printf 'kwdemo-20261210\n' > "$STAGE/usr/lib/kw-image"

cat > "$STAGE/etc/passwd" <<'EOF'
root:x:0:0:root:/root:/bin/sh
user:x:1000:1000:user:/home/user:/bin/sh
EOF
cat > "$STAGE/etc/group" <<'EOF'
root:x:0:
user:x:1000:
tty:x:5:
EOF
cat > "$STAGE/etc/hostname" <<'EOF'
kwdemo
EOF
cat > "$STAGE/etc/nsswitch.conf" <<'EOF'
hosts: files
EOF
# The repo image's files are root's and the demo's visitor may run as uid 1000;
# git refuses a repository owned by another user without this.
cat > "$STAGE/etc/gitconfig" <<'EOF'
[safe]
	directory = *
[core]
	pager = cat
EOF

# busybox init handles PID 1 duties (respawn, poweroff/reboot on SIGTERM,
# job control for the console), so kw-init mounts the disks and hands over.
cat > "$STAGE/etc/inittab" <<'EOF'
::sysinit:/usr/lib/kw/rc
hvc0::respawn:/bin/sh -l
::respawn:/usr/bin/kwbox tty serve
::ctrlaltdel:/bin/reboot
::shutdown:/bin/sync
EOF

# Login shell environment: TERM (busybox init leaves vt102), PATH, XDG, HOME.
cat > "$STAGE/etc/profile" <<'EOF'
export HOME=${HOME:-/home/user}
export TERM=xterm-256color
export TERMINFO_DIRS=/usr/share/terminfo
export XDG_CONFIG_HOME=$HOME/.config XDG_DATA_HOME=$HOME/.local/share
export XDG_STATE_HOME=$HOME/.local/state XDG_CACHE_HOME=$HOME/.cache
export PATH=/usr/local/sbin:/usr/local/bin:/usr/bin:/bin:/nix/var/nix/profiles/default/bin
export PAGER=cat
# A prompt the boot-time harness can wait for.
export PS1='kwdemo:\w\$ '
# The console shell runs as root, so use the repo path rather than ~.
cd /home/user/nix-config 2>/dev/null || cd "$HOME"
EOF

# kw-init: PID 1 of the image. unkernel mounted /dev /proc /sys /run /tmp and
# pivot_root'ed into the overlay before exec'ing this file. It mounts the repo
# disk and hands PID 1 to busybox init (/etc/inittab).
cat > "$STAGE/usr/local/sbin/kw-init" <<EOF
#!/bin/busybox sh
# PID 1 for the nvim demo image.
export PATH=/bin:/usr/bin
export TERM=xterm-256color
export TERMINFO_DIRS=/usr/share/terminfo

# Writable copy of the repo: erofs lower (/dev/wdb) + tmpfs upper, bind-mounted
# at ~/nix-config. The overlay's upper must not live on / (EINVAL), hence tmpfs.
mkdir -p /mnt/repo /mnt/up /mnt/merged
if [ -b /dev/wdb ]; then
  mount -t erofs -o ro /dev/wdb /mnt/repo &&
  mount -t tmpfs -o mode=0755 tmpfs /mnt/up &&
  mkdir -p /mnt/up/upper /mnt/up/work &&
  mount -t overlay overlay -o lowerdir=/mnt/repo,upperdir=/mnt/up/upper,workdir=/mnt/up/work /mnt/merged &&
  mount --bind /mnt/merged /home/user/nix-config
else
  echo "kw-init: no /dev/wdb (repo disk); ~/nix-config stays empty"
fi

# The guest account owns its home; the repo's own files stay root's (read-only
# for uid 1000, which is why /etc/gitconfig sets safe.directory = *).
chown 1000:1000 /home/user /home/user/nix-config

exec /bin/busybox init
EOF
chmod 0755 "$STAGE/usr/local/sbin/kw-init"

nix shell nixpkgs#erofs-utils -c mkfs.erofs -L kwroot -z lz4hc,9 --all-root \
  -T 1765000000 "$OUT" "$STAGE" 2>&1 | tail -5

ls -l "$OUT"
sha256sum "$OUT" | tee "$OUT.sha256"

# The root image of the browser demo: an erofs filesystem (volume label
# kwroot) holding the runtime closure of the aarch64 guest packages plus the
# files that boot the guest straight into nvim.
#
# The derivation runs on the build host (x86_64 or aarch64); only its inputs
# are aarch64 store paths, which a host without an aarch64 builder can still
# substitute. Its output keeps no references to them
# (unsafeDiscardReferences), so the image is a self-contained artifact rather
# than a store path that pins the whole guest closure.
#
# What the guest does with it is in nix/guest/: an inittab on hvc0, kw-init as
# PID 1 (mounts the repo disk) and kw-session (drops to uid 1000, runs nvim).
{
  lib,
  runCommand,
  closureInfo,
  erofs-utils,
  # A nixpkgs instance for the guest architecture; every path taken from it is
  # substituted, never built here.
  guestPkgs,
  # The guest nvim to run: the wrapped nixvim profile, or the stock
  # neovim-unwrapped for the reference image.
  nvim,
  # Further guest packages whose closure belongs in the image and whose bin/
  # belongs on /usr/bin (nixd and the tree-sitter parser for the stock image,
  # which carry no config that references them).
  additionalGuestPackages ? [ ],
  # The distro name: /usr/lib/kw-distro, the key unkernel keeps a distro's
  # root changes under, and what the boot messages call the image.
  distroName ? "kwdemo",
  # erofs volume label. unkernel boots the disk with this label as the root.
  imageLabel ? "kwroot",
  name ? "nvim-web-demo-rootfs",
  # Timestamp of every file and of the image id: 2025-12-06T05:46:40Z, so two
  # builds from the same inputs are byte-identical.
  sourceDateEpoch ? 1765000000,
  # erofs otherwise generates a random filesystem UUID per build, which would
  # make the image (and the sha256 published next to it) differ every time.
  imageUUID ? "8f1c5f3a-6d2e-4c1b-9c47-0a5f2b7d9e31",
}:
let
  inherit (guestPkgs)
    busybox
    gitMinimal
    ripgrep
    fd
    ncurses
    ;

  # Every guest package whose closure goes into the image. busybox is here for
  # its binary (its applets come from the symlinks below); ncurses for the
  # terminfo database.
  guestPackages = [
    nvim
    busybox
    gitMinimal
    ripgrep
    fd
    # nvim needs xterm-256color, and no nix closure carries a terminfo
    # database: the ncurses `out` output does.
    ncurses.out
  ]
  ++ additionalGuestPackages;

  # The packages whose bin/ is linked into /usr/bin. busybox is left out: it
  # ships a directory of applet symlinks that /bin already covers, and ncurses
  # would shadow /bin/clear and /bin/reset.
  linkedPackages = [
    nvim
    gitMinimal
    ripgrep
    fd
  ]
  ++ additionalGuestPackages;

  # Applets exposed as /bin/<name>. busybox dispatches on argv[0], so these
  # are one binary and a pile of symlinks. setuidgid is what kw-session uses
  # to drop to the visitor; the shell needs the usual file and process tools.
  busyboxApplets = [
    "sh"
    "ash"
    "mount"
    "umount"
    "mountpoint"
    "mkdir"
    "ln"
    "ls"
    "cat"
    "dd"
    "df"
    "free"
    "ps"
    "top"
    "stty"
    "chmod"
    "chown"
    "chgrp"
    "sleep"
    "date"
    "awk"
    "sed"
    "grep"
    "egrep"
    "tr"
    "head"
    "tail"
    "cut"
    "wc"
    "env"
    "id"
    "setsid"
    "setuidgid"
    "find"
    "echo"
    "sync"
    "hostname"
    "readlink"
    "stat"
    "test"
    "printf"
    "kill"
    "killall"
    "pgrep"
    "pkill"
    "poweroff"
    "reboot"
    "halt"
    "mknod"
    "mktemp"
    "more"
    "less"
    "seq"
    "sort"
    "uniq"
    "xargs"
    "tee"
    "which"
    "du"
    "rm"
    "mv"
    "cp"
    "touch"
    "uname"
    "nproc"
    "dmesg"
    "sysctl"
    "clear"
    "tty"
    "timeout"
    "watch"
    "vi"
    "diff"
    "dirname"
    "basename"
    "yes"
    "rev"
    "od"
    "hexdump"
    "strings"
    "true"
    "false"
    "getty"
    "login"
    "su"
    "switch_root"
    "pivot_root"
    "tar"
    "gzip"
  ];

  # The runtime closure of the guest packages. closureInfo runs here, on the
  # build host, over those paths: exportReferencesGraph only needs them to be
  # in the store, not to run.
  closure = closureInfo { rootPaths = guestPackages; };

  imageId = "${distroName}-${toString sourceDateEpoch}";
in
runCommand name
  {
    nativeBuildInputs = [ erofs-utils ];
    # Heavy in I/O and pointless to hand to a remote builder; a binary cache
    # that already has the image is still welcome to serve it.
    preferLocalBuild = true;
    # The image contains the guest closure as data. Discarding references
    # keeps the output from depending on half a gigabyte of aarch64 store
    # paths. Reference scanning can only be turned off for structured
    # attributes.
    __structuredAttrs = true;
    unsafeDiscardReferences.out = true;
  }
  ''
    set -euo pipefail

    # Deterministic copy order and permissions.
    umask 022

    root=$PWD/root
    mkdir -p "$out" "$root"/nix/store \
             "$root"/{proc,sys,dev,run,tmp,mnt} \
             "$root"/{root,home/user/nix-config} \
             "$root"/bin \
             "$root"/usr/bin \
             "$root"/usr/local/sbin \
             "$root"/usr/local/bin \
             "$root"/usr/lib \
             "$root"/usr/share \
             "$root"/var/tmp

    # Static guest files: /etc, kw-init, kw-session, the repo mount point.
    # The store copy of ${./guest} is read-only, so make the tree writable
    # again before adding the generated files next to it.
    cp -a ${./guest}/. "$root"/
    chmod -R u+w "$root"
    chmod 0755 "$root/usr/local/sbin/kw-init" "$root/usr/local/bin/kw-session"

    # The two markers unkernel's initramfs reads: the distro name (it refuses
    # an image without one) and the image id (root changes from a different
    # image are set aside rather than replayed).
    printf '%s\n' ${lib.escapeShellArg distroName} > "$root/usr/lib/kw-distro"
    printf '%s\n' ${lib.escapeShellArg imageId} > "$root/usr/lib/kw-image"
    printf '%s\n' ${lib.escapeShellArg distroName} > "$root/etc/hostname"

    # The closure in /nix/store. Sorted, so readdir order (and therefore the
    # image) is the same in every build.
    while IFS= read -r path; do
      cp -a --no-preserve=ownership "$path" "$root/nix/store/"
    done < <(sort ${closure}/store-paths)

    # /bin: one busybox binary, every applet a symlink to it.
    install -m 0755 ${busybox}/bin/busybox "$root/bin/busybox"
    for applet in ${lib.concatStringsSep " " (map (a: lib.escapeShellArg a) busyboxApplets)}; do
      ln -s busybox "$root/bin/$applet"
    done

    # /usr/bin: each linked package's binaries, by the names they ship.
    for pkg in ${lib.concatStringsSep " " (map (p: lib.escapeShellArg "${p}") linkedPackages)}; do
      if [ ! -d "$pkg/bin" ]; then
        continue
      fi
      for binary in "$pkg"/bin/*; do
        if [ -d "$binary" ]; then
          continue
        fi
        ln -s "$binary" "$root/usr/bin/$(basename "$binary")"
      done
    done

    # terminfo: nvim looks here (kw-session sets TERMINFO_DIRS as well).
    ln -s ${ncurses.out}/share/terminfo "$root/usr/share/terminfo"

    # The image: kwroot, lz4hc like the old script, every file root-owned (the
    # visitor's home is chowned at boot, and the repo disk carries its own
    # ownership), no xattrs (nothing in the guest reads them), and a fixed UUID
    # and timestamp, so the sha256 is a function of the contents alone.
    mkfs.erofs \
      -L ${lib.escapeShellArg imageLabel} \
      -z lz4hc,9 \
      --all-root \
      -T ${toString sourceDateEpoch} \
      -U ${lib.escapeShellArg imageUUID} \
      -x-1 \
      -d0 \
      "$out/nvim.erofs" "$root"

    # The digest the page and the harnesses expect next to the image. Written
    # from inside $out, so the file does not mention the build path.
    (cd "$out" && sha256sum nvim.erofs > nvim.erofs.sha256)
  ''

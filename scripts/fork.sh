#!/bin/sh
# Usage: scripts/fork.sh prepare|save|status <client|element-call> [workdir]
set -eu

usage() { echo "usage: $0 prepare|save|status <client|element-call> [workdir]" >&2; exit 2; }
[ $# -ge 2 ] || usage
cmd=$1 name=$2
root=$(cd "$(dirname "$0")/.." && pwd)
src=$root/$name
[ -f "$src/UPSTREAM" ] || { echo "no fork named '$name'" >&2; exit 2; }
. "$src/UPSTREAM"
work=${3:-$root/.forks/$name}

overlay_files() {
  (cd "$src" && find . \( -name node_modules -o -name dist -o -path ./patches \) -prune -o -type f \
    ! -path ./UPSTREAM ! -path ./spear.Dockerfile -print | sed 's|^\./||' | LC_ALL=C sort)
}

new_files() { git -C "$work" ls-files --others --exclude-standard | LC_ALL=C sort; }
changed_files() { git -C "$work" diff --name-only HEAD | LC_ALL=C sort; }

write_patches() {
  out=$1
  changed_files | while IFS= read -r f; do
    mkdir -p "$out/$(dirname "$f")"
    git -C "$work" diff --binary HEAD -- "$f" >"$out/$f.patch"
  done
}

in_sync() {
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  write_patches "$tmp/p"
  mkdir -p "$tmp/p" "$tmp/none"
  saved=$src/patches
  [ -d "$saved" ] || saved=$tmp/none
  diff -r "$tmp/p" "$saved" >/dev/null || return 1
  [ "$(new_files)" = "$(overlay_files)" ] || return 1
  overlay_files | while IFS= read -r f; do cmp -s "$src/$f" "$work/$f" || return 1; done
}

prepare() {
  if [ -e "$work" ]; then
    if [ -d "$work/.git" ] && in_sync; then echo "$work is already up to date"; return; fi
    echo "$work has changes that are not saved (run: $0 save $name), or differs from the repo." >&2
    echo "Delete it to start over." >&2
    exit 1
  fi
  # Built next to it and renamed at the end, so an unfinished checkout is never taken for a finished one.
  final=$work
  mkdir -p "$(dirname "$final")"
  work=$(mktemp -d "$final.XXXXXX")
  trap 'rm -rf "$work"' EXIT
  chmod 755 "$work"
  git -C "$work" init -q
  git -C "$work" fetch -q --depth 1 "$REPO" "$COMMIT"
  git -C "$work" -c advice.detachedHead=false checkout -q FETCH_HEAD
  [ "$(git -C "$work" rev-parse HEAD)" = "$COMMIT" ] || { echo "upstream commit mismatch" >&2; exit 1; }
  if [ -d "$src/patches" ]; then
    find "$src/patches" -name '*.patch' | LC_ALL=C sort | while IFS= read -r p; do
      git -C "$work" apply --whitespace=nowarn "$p" || { echo "patch failed: ${p#"$src"/}" >&2; exit 1; }
    done
  fi
  overlay_files | (cd "$src" && tar -cf - -T -) | (cd "$work" && tar -xf -)
  mv "$work" "$final"
  echo "$name ($TAG) ready in $final"
}

save() {
  [ -d "$work/.git" ] || { echo "nothing to save: $work does not exist" >&2; exit 1; }
  # Saving a checkout that is broken or of another version would delete our patches.
  [ "$(git -C "$work" rev-parse -q --verify HEAD)" = "$COMMIT" ] && [ -f "$work/package.json" ] ||
    { echo "not saved: $work isn't a finished checkout of $TAG ($COMMIT)" >&2; exit 1; }
  git -C "$work" diff --quiet HEAD || [ $? = 1 ] || { echo "not saved: git diff failed in $work" >&2; exit 1; }
  rm -rf "$src/patches"
  write_patches "$src/patches"
  [ -d "$src/patches" ] && [ -z "$(ls -A "$src/patches")" ] && rmdir "$src/patches"
  keep=$(new_files)
  overlay_files | while IFS= read -r f; do
    printf '%s\n' "$keep" | grep -qxF "$f" || rm "$src/$f"
  done
  new_files | (cd "$work" && tar -cf - -T -) | (cd "$src" && tar -xf -)
  find "$src" -mindepth 1 -type d -empty -not -path '*/node_modules/*' -delete
  echo "saved $(changed_files | wc -l) patched and $(new_files | wc -l) new files to $name/"
}

case $cmd in
  prepare) prepare ;;
  save) save ;;
  status) if in_sync; then echo "$name: saved"; else echo "$name: unsaved changes in $work"; exit 1; fi ;;
  *) usage ;;
esac

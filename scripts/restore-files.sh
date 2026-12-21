#!/bin/sh
# Puts a backup's live files back. First it moves each file under <data>/live that the backup does not hold (one
# uploaded after the backup was made) to the same path under <aside>, so it is kept rather than left with no record of
# it; then it unpacks the backup's files over <data>. The last line it prints is how many files it moved aside.
# scripts/revert.sh and scripts/restore.sh run it inside the migrate container, as root, from stdin:
#
#   sh -s -- <data folder> <files.tar.gz> <aside folder> < scripts/restore-files.sh
set -eu
data=$1
archive=$2
aside=$3
held="$aside/.in-backup"
moving="$aside/.moving"
# Listed on its own first: in a pipe, a backup that cannot be read would list nothing and move every file aside.
tar -tzf "$archive" > "$held"
sed 's|^\./||; s|/$||' "$held" | LC_ALL=C sort > "$held.sorted"
mv -f "$held.sorted" "$held"
moved=0
if [ -d "$data/live" ]; then
  (cd "$data" && find live \( -type f -o -type l \) -print) | LC_ALL=C sort | LC_ALL=C comm -23 - "$held" > "$moving"
  while IFS= read -r p; do
    mkdir -p "$aside/$(dirname "$p")"
    mv "$data/$p" "$aside/$p"
    moved=$((moved + 1))
  done < "$moving"
fi
rm -f "$held" "$moving"
tar -C "$data" -xzf "$archive"
echo "$moved"

#!/bin/sh
# gitfacts.sh COMMIT: every number the report takes from the repository, counted at one commit.
# Run it in a clone of the repository. The report's numbers are from commit eae57989b (20 December 2026).
set -eu
c=${1:-eae57989b}
echo "commit: $(git rev-parse "$c")"
echo "commit date: $(git log -1 --format=%ad --date=iso-strict "$c")"
echo "first commit date: $(git log --reverse --format=%ad --date=iso-strict "$c" | head -1)"
first=$(git log --reverse --format=%at "$c" | head -1)
last=$(git log -1 --format=%at "$c")
echo "hours from the first commit to this commit: $(( (last - first) / 3600 ))"
echo "commits: $(git rev-list --count "$c")"
echo "commits that are not merges: $(git rev-list --count --no-merges "$c")"
echo "merge commits: $(git rev-list --count --merges "$c")"
echo "commits with the subject 'Land NAME's lane': $(git log --format=%s "$c" | grep -c "^Land .* lane")"
echo "different lane names in those subjects: $(git log --format=%s "$c" | grep -o "^Land [^ ]*'s lane" | sort -u | wc -l | tr -d ' ')"
echo "clock hours with a commit: $(git log --format=%ad --date=format:'%Y-%m-%d %H' "$c" | sort -u | wc -l | tr -d ' ')"
echo "commits a day (UTC):"
TZ=UTC git log --format=%ad --date=format-local:'%Y-%m-%d' "$c" | sort | uniq -c
count() {
  files=$(git ls-tree -r --name-only "$c" -- "$1" | grep '\.qk$' | wc -l | tr -d ' ')
  lines=$(git ls-tree -r --name-only "$c" -- "$1" | grep '\.qk$' | while read -r f; do git show "$c:$f"; done | wc -l | tr -d ' ')
  echo ".qk under $1: $files files, $lines lines"
}
count mercury
count compiler
count library
count secure
count editor
count quicksilver
echo ".qk in the whole tree: $(git ls-tree -r --name-only "$c" | grep -c '\.qk$') files"
echo "files under seed/: $(git ls-tree -r --name-only "$c" -- seed | wc -l | tr -d ' '), bytes: $(git ls-tree -r -l "$c" -- seed | awk '{s += $4} END {print s}')"
echo "largest file under seed/: $(git ls-tree -r -l "$c" -- seed | sort -k4 -n | tail -1 | awk '{print $5, $4, "bytes"}')"
echo "tracked files: $(git ls-tree -r --name-only "$c" | wc -l | tr -d ' ')"
echo ".qk in the whole tree: $(git ls-tree -r --name-only "$c" | grep '\.qk$' | while read -r f; do git show "$c:$f"; done | wc -l | tr -d ' ') lines"
for f in seed/zero/seed seed/linux/seed seed/x64/seed; do
  echo "$f: $(git cat-file -s "$c:$f") bytes, $(git show "$c:$f" | LC_ALL=C tr -d '\000' | wc -c | tr -d ' ') of them not zero"
done

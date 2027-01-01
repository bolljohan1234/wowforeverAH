#!/usr/bin/env bash
# Called by site.yml when the newest code fails its tests: puts back the newest earlier version of the page's code that passes its own
# tests. The collected prices are left alone, so the site keeps getting fresh prices while the broken change is held back.
set -u
cd "$(dirname "$0")/.."
CODE="site tools reference tests"
[ "$(git rev-parse --is-shallow-repository)" = "true" ] && git fetch -q --filter=blob:none --unshallow origin
for c in $(git log --format=%H -n 20 --skip=1 HEAD -- $CODE); do
  git cat-file -e "$c:tests/run.sh" 2>/dev/null || break        # older than the tests: can't be checked
  rm -rf $CODE && git checkout -q "$c" -- $CODE || exit 1
  echo "--- trying $(git log -1 --format='%h %s' "$c")"
  if bash tests/run.sh; then echo "::warning::Published the code from $(git log -1 --format='%h %s' "$c") instead"; exit 0; fi
done
echo "::error::No earlier version passes either; nothing is published"
exit 1

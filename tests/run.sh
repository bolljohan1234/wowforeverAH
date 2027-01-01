#!/usr/bin/env bash
# Every website test. Ends with an error when one fails; site.yml then publishes the newest version that passes instead.
# needs: node, Google Chrome, and: pip install -r tests/requirements.txt
set -u
cd "$(dirname "$0")/.."
bad=0
node --test tests/site/*.test.js || bad=1
python tests/site/browser_test.py || bad=1
exit $bad

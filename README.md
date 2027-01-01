# wowforeverAH
## Tests

`tests/run.sh` runs the website's own code on made-up trades, one test per bug found so far, and opens every tab in Chrome. It runs on every pull request, and again before the site is published: when a test fails, the newest earlier version that passes is published with the fresh prices instead. Found a new bug? Add a test that fails first, then fix it. Never put anything from a real game file in `tests/`.

#!/usr/bin/env python3
"""
Lists the holes in the price history (iteration 5, step 5.0).

Blizzard publishes a new auction house snapshot about once an hour. Any stretch of more than
90 minutes between two saved snapshots is a gap. Each missed hourly snapshot gets a cause from runs.csv (a run in the hour after it could have caught it):
  no_run       GitHub did not start the collector in that time (scheduled runs dropped or delayed)
  no_new_data  the collector ran but Blizzard had nothing newer
  failed       the collector ran and failed
  before_log   the gap is older than runs.csv, so the cause is unknown

Writes gaps.csv: from_utc, to_utc, hours, missed_snapshots, cause, runs_in_gap.
Standard library only. Usage: python tools/gaps.py [repo_dir]
"""
import csv
import sys
from datetime import datetime, timedelta
from pathlib import Path

GAP = timedelta(minutes=90)


def parse(s):
    return datetime.strptime(s[:16], "%Y-%m-%dT%H:%M")


def main(repo="."):
    repo = Path(repo)
    snaps = []
    for p in (repo / "data").glob("*/*/*/*.csv.gz"):
        try:
            snaps.append(datetime.strptime("".join(p.parts[-4:-1]) + p.name[:4], "%Y%m%d%H%M"))
        except ValueError:
            pass
    snaps.sort()
    runs = []
    log_start = None
    runs_file = repo / "runs.csv"
    if runs_file.exists():
        with open(runs_file, newline="", encoding="utf-8") as f:
            for r in csv.DictReader(f):
                if r.get("result") == "legacy":
                    continue
                try:
                    t = parse(r["run_utc"])
                except (KeyError, ValueError):
                    continue
                runs.append((t, r.get("result", "")))
                log_start = t if log_start is None else min(log_start, t)
    rows = []
    for a, b in zip(snaps, snaps[1:]):
        if b - a <= GAP:
            continue
        # each missing hourly snapshot could only have been caught by a run in the hour after it
        n = max(0, round((b - a).total_seconds() / 3600) - 1)
        causes = []
        inside = 0
        for k in range(1, n + 1):
            m = a + timedelta(hours=k)
            seen = [res for t, res in runs if m <= t < m + timedelta(hours=1)]
            inside += len(seen)
            if log_start is None or m < log_start:
                causes.append("before_log")
            elif not seen:
                causes.append("no_run")
            elif "failed" in seen:
                causes.append("failed")
            else:
                causes.append("no_new_data")
        cause = "+".join(sorted(set(causes))) or "no_new_data"
        hours = (b - a).total_seconds() / 3600
        rows.append([a.strftime("%Y-%m-%dT%H:%MZ"), b.strftime("%Y-%m-%dT%H:%MZ"), round(hours, 2),
                     n, cause, inside])
    with open(repo / "gaps.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["from_utc", "to_utc", "hours", "missed_snapshots", "cause", "runs_in_gap"])
        w.writerows(rows)
    missed = sum(r[3] for r in rows)
    print(f"{len(snaps)} snapshots, {len(rows)} gaps, about {missed} missed snapshots")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else ".")

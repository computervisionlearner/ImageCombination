"""Sample the aggregate RSS of just the launched benchmark process tree on macOS/Linux."""
import json
import subprocess
import sys
import time

with subprocess.Popen(sys.argv[1:]) as process:
    peak = 0
    samples = 0
    while process.poll() is None:
        ps = subprocess.check_output(["ps", "-axo", "pid=,ppid=,rss="], text=True)
        children = {}
        for line in ps.splitlines():
            pid, parent, rss = map(int, line.split())
            children.setdefault(parent, []).append((pid, rss))
        pending = [process.pid]
        total = 0
        while pending:
            for pid, rss in children.get(pending.pop(), ()):
                total += rss
                pending.append(pid)
        peak = max(peak, total)
        samples += 1
        time.sleep(0.1)
    if process.returncode:
        sys.exit(process.returncode)
    print(json.dumps(dict(peakMiB=round(peak / 1024, 1), samples=samples)))

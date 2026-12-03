"""Capture host BOOTTIME after terminating the disposable probe's resident helper."""
import json
import os
from pathlib import Path
import signal
import sys
import time


def kill_helper(parent_pid, proc=Path('/proc')):
    children = (proc / str(parent_pid) / 'task' / str(parent_pid) / 'children').read_text().split()
    helpers = []
    for pid in children:
        try:
            command = (proc / pid / 'cmdline').read_text()
        except FileNotFoundError:
            continue
        if '/opt/verity-egress/project-egress-deadline.py\0--serve' in command:
            helpers.append({'pid': int(pid), 'command': command})
    if len(helpers) != 1:
        raise ValueError('Exactly one actual resident deadline helper must be present')
    helper = helpers[0]
    os.kill(helper['pid'], signal.SIGKILL)
    # Sampling after the syscall bounds dispatch even if this process was descheduled.
    killed_at = time.clock_gettime_ns(time.CLOCK_BOOTTIME)
    return {'helper': helper, 'killedAtBootNs': str(killed_at)}


if __name__ == '__main__':
    print(json.dumps(kill_helper(int(sys.argv[1]))))

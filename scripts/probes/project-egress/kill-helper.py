"""Capture host BOOTTIME after terminating the disposable probe's resident helper."""
import json
import os
from pathlib import Path
import signal
import sys
import time


def process_state(pid, proc):
    try:
        return (proc / str(pid) / 'stat').read_text().rsplit(') ', 1)[1].split()[0]
    except FileNotFoundError:
        return 'gone'


def wait_for_exit(pid, proc):
    deadline = time.monotonic() + 1
    while process_state(pid, proc) not in ('gone', 'Z'):
        if time.monotonic() >= deadline:
            raise TimeoutError('Resident helper did not exit within the proof budget')
        time.sleep(0.005)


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
    wait_for_exit(helper['pid'], proc)
    exited_at = time.clock_gettime_ns(time.CLOCK_BOOTTIME)
    return {'helper': helper, 'killedAtBootNs': str(killed_at), 'exitedAtBootNs': str(exited_at)}


if __name__ == '__main__':
    print(json.dumps(kill_helper(int(sys.argv[1]))))

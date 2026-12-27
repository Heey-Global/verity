#!/usr/bin/env python3
"""Exercise the local network guard against a real Docker daemon and synthetic devices.

Runs as root in a disposable, privileged container or VM that has its own network namespace.
Every address below belongs to this namespace; nothing outside it is contacted.
"""

import http.client
import json
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(os.environ.get('PROBE_DIR', '/probe'))
SPEC = json.loads((HERE / 'spec.json').read_text())
GVISOR = os.environ.get('PROBE_RUNSC')
TABLE = 'verity_local_network'
LAN, TEN, SEVENTEEN, VPN = '192.168.77.10', '10.55.0.10', '172.31.9.10', '100.99.0.10'
METADATA, HOST_LAN, DAEMON_DNS = '169.254.169.254', '192.168.77.1', '192.168.77.11'
PUBLIC, PUBLIC6, ULA = '203.0.113.10', '2001:db8:9::10', 'fd77::10'
FAILED = []

RECEIVER = '''
import socket, sys
s = socket.socket(socket.AF_INET6); s.setsockopt(1, 2, 1); s.setsockopt(41, 26, 0)
s.bind(("::", int(sys.argv[1]))); s.listen(50)
while True:
    c, _ = s.accept(); c.sendall(b"OK"); c.close()
'''
DNS = f'''
import socket, sys, threading
def tcp():
    s = socket.socket(); s.setsockopt(1, 2, 1); s.bind((sys.argv[1], 53)); s.listen(5)
    while True:
        c, _ = s.accept(); c.sendall(b"OK"); c.close()
threading.Thread(target=tcp, daemon=True).start()
s = socket.socket(2, 2); s.bind((sys.argv[1], 53))
while True:
    q, peer = s.recvfrom(2000); end = q.index(0, 12) + 5; a = q[end - 4:end - 2] == b"\\0\\1"
    answer = b"\\xc0\\x0c\\0\\1\\0\\1\\0\\0\\0\\5\\0\\4" + socket.inet_aton("{LAN}") if a else b""
    count = b"\\0\\1" if a else b"\\0\\0"
    s.sendto(q[:2] + b"\\x81\\x80\\0\\1" + count + b"\\0\\0\\0\\0" + q[12:end] + answer, peer)
'''
ECHO = f'''
import socket, threading
s = socket.socket(); s.setsockopt(1, 2, 1); s.bind(("{LAN}", 9001)); s.listen(5)
def serve(c):
    while data := c.recv(9):
        open("/tmp/echo.log", "ab").write(data + b"\\n"); c.sendall(data)
while True:
    threading.Thread(target=serve, args=(s.accept()[0],), daemon=True).start()
'''
CONNECT = '''
import socket, sys
for target in sys.argv[1:]:
    host, port = target.rsplit("@", 1)
    try:
        info = socket.getaddrinfo(host, int(port))[0]
        s = socket.socket(info[0]); s.settimeout(3); s.connect(info[4]); s.recv(2); print("open")
    except Exception as error:
        print("blocked", type(error).__name__)
'''
HOLD = f'''
import socket, time
s = socket.create_connection(("{LAN}", 9001), 5); s.settimeout(3)
for i in range(60):
    try:
        s.sendall(b"m%02d" % i); s.recv(9); print("ok", flush=True)
    except Exception:
        print("ended", flush=True); break
    time.sleep(0.5)
'''
IDLE = ['python3', '-m', 'http.server', '8000']


def run(command, check=True, timeout=120):
    done = subprocess.run(command, shell=isinstance(command, str), capture_output=True, text=True, timeout=timeout)
    if check and done.returncode:
        raise RuntimeError(f'{command}: {done.stderr[-800:]}')
    return done.stdout.strip()


def background(command):
    return subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def check(name, ok, detail=''):
    if not ok:
        FAILED.append(name)
    print('PASS' if ok else 'FAIL', name, detail, flush=True)


class UnixHTTP(http.client.HTTPConnection):
    def __init__(self, path, timeout=90):
        super().__init__('localhost', timeout=timeout)
        self.path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.path)


def call(path, method, url, body=None):
    connection = UnixHTTP(path)
    connection.request(method, url, None if body is None else json.dumps(body), {'content-type': 'application/json'})
    response = connection.getresponse()
    data = response.read()
    if response.status >= 400:
        raise RuntimeError(f'{method} {url}: {response.status} {data[:900]!r}')
    try:
        return json.loads(data)
    except ValueError:
        return data


def docker(method, url, body=None):
    return call('/var/run/docker.sock', method, url, body)


def topology():
    """The operator's devices live in one namespace, each network behind its own link."""
    run('ip netns add lan && ip netns exec lan ip link set lo up')
    links = [
        (HOST_LAN, LAN, 24), ('100.64.0.1', VPN, 10), ('203.0.113.1', PUBLIC, 24),
        ('10.55.0.1', TEN, 24), ('172.31.9.1', SEVENTEEN, 24),
    ]
    for index, (host, peer, prefix) in enumerate(links):
        run(
            f'ip link add h{index} type veth peer name p{index} && ip link set p{index} netns lan && '
            f'ip addr add {host}/{prefix} dev h{index} && ip link set h{index} up && '
            f'ip netns exec lan ip addr add {peer}/{prefix} dev p{index} && ip netns exec lan ip link set p{index} up'
        )
    run(f'ip netns exec lan ip addr add {METADATA}/32 dev p2 && ip route add {METADATA}/32 dev h2')
    run('sysctl -w net.ipv6.conf.all.disable_ipv6=0 net.ipv6.conf.all.forwarding=1', check=False)
    for index, network, peer in ((0, 'fd77::', ULA), (2, '2001:db8:9::', PUBLIC6)):
        run(f'ip addr add {network}1/64 dev h{index} nodad && ip netns exec lan ip addr add {peer}/64 dev p{index} nodad')
    Path('/etc/resolv.conf').write_text(f'nameserver {LAN}\n')
    lan = ['ip', 'netns', 'exec', 'lan', 'python3', '-c']
    background([*lan, RECEIVER, '9000'])
    run(f'ip netns exec lan ip addr add {DAEMON_DNS}/24 dev p0')
    background([*lan, DNS, LAN])
    background([*lan, DNS, DAEMON_DNS])
    background([*lan, ECHO])
    background(['python3', '-c', RECEIVER, '9100'])


def start_docker():
    if GVISOR:
        arguments = ['--platform=systrap', '--network=sandbox', '--host-uds=create']
        Path('/etc/docker').mkdir(exist_ok=True)
        Path('/etc/docker/daemon.json').write_text(
            json.dumps({'runtimes': {'runsc-project': {'path': GVISOR, 'runtimeArgs': arguments}}})
        )
    subprocess.Popen('exec dockerd >/tmp/dockerd.log 2>&1', shell=True)
    for _ in range(120):
        try:
            return docker('GET', '/version')['Version']
        except (OSError, RuntimeError):
            time.sleep(1)
    raise RuntimeError(Path('/tmp/dockerd.log').read_text()[-3000:])


def network(name, ipv6=False):
    # The body of ensureNetwork in packages/server/src/docker.ts.
    body = {'Name': name, 'Driver': 'bridge', 'CheckDuplicate': True}
    docker('POST', '/networks/create', {**body, 'EnableIPv6': True} if ipv6 else body)
    inspected = docker('GET', f'/networks/{name}')
    gateways = [entry['Gateway'].split('/')[0] for entry in inspected['IPAM']['Config'] if 'Gateway' in entry]
    return 'br-' + inspected['Id'][:12], gateways


def container(name, attached, runtime, published=None, dns=None):
    host = {'NetworkMode': attached, 'Runtime': runtime, 'CapDrop': ['ALL'], 'SecurityOpt': ['no-new-privileges=true']}
    if dns:
        host['Dns'] = [dns]
    if published:
        host['PortBindings'] = {'8000/tcp': [{'HostPort': published}]}
    body = {'Image': 'probe:local', 'User': '1000:1000', 'Cmd': IDLE, 'ExposedPorts': {'8000/tcp': {}}, 'HostConfig': host}
    docker('POST', f'/containers/create?name={name}', body)
    docker('POST', f'/containers/{name}/start')


class Guard:
    """The guard container exactly as the Server creates it, driven over its socket."""

    def __init__(self, bridges):
        volume = SPEC['volumeMounts'][0]
        mountpoint = docker('POST', '/volumes/create', {'Name': volume['volume']})['Mountpoint']
        self.directory = Path(mountpoint) / volume['subpath']
        self.directory.mkdir()
        os.chown(self.directory, 1000, 1000)
        self.directory.chmod(0o770)
        self.mount = {'Type': 'volume', 'Source': volume['volume'], 'VolumeOptions': {'Subpath': volume['subpath']}}
        self.state = {'sandboxes': bridges, 'builds': [], 'allowed': []}
        self.boot = None
        for directory in ('/run/systemd/system', '/etc/systemd/system'):
            Path(directory).mkdir(parents=True, exist_ok=True)
        docker('POST', f"/containers/create?name={SPEC['name']}", {
            'Image': SPEC['image'], 'Entrypoint': SPEC['entrypoint'], 'Cmd': SPEC['command'],
            'User': SPEC['user'], 'Env': SPEC['env'], 'Labels': SPEC['labels'],
            'HostConfig': {
                'Init': True, 'NetworkMode': SPEC['network'], 'Binds': SPEC['binds'],
                'Mounts': [{**self.mount, 'Target': volume['target']}],
                'RestartPolicy': {'Name': SPEC['restartPolicy']}, 'ReadonlyRootfs': SPEC['readOnlyRootfs'],
                'CapDrop': SPEC['capDrop'], 'CapAdd': SPEC['capAdd'], 'SecurityOpt': SPEC['securityOpt'],
                'PidsLimit': SPEC['pidsLimit'], 'Memory': SPEC['memoryBytes'],
            },
        })
        self.start()

    def start(self):
        docker('POST', f"/containers/{SPEC['name']}/start")
        for _ in range(120):
            try:
                UnixHTTP(str(self.directory / 'control.sock'), 2).connect()
                return
            except OSError:
                time.sleep(0.5)
        raise RuntimeError(run(f"docker logs {SPEC['name']} 2>&1", check=False))

    def stop(self):
        run(f"docker stop -t 2 {SPEC['name']}")

    def sync(self, **change):
        self.state.update(change)
        reply = call(str(self.directory / 'control.sock'), 'POST', '/v1/sync', self.state)
        self.boot = reply['boot']
        return reply['refused']

    def access_as(self, uid):
        name = f'as-{uid}'
        code = '''
import socket
try:
    socket.socket(socket.AF_UNIX).connect('/d/control.sock'); print('connected')
except PermissionError:
    print('refused')
'''
        docker('POST', f'/containers/create?name={name}', {
            'Image': 'probe:local', 'User': f'{uid}:{uid}', 'Cmd': ['python3', '-c', code],
            'HostConfig': {'NetworkMode': 'none', 'CapDrop': ['ALL'], 'Mounts': [{**self.mount, 'Target': '/d'}]},
        })
        docker('POST', f'/containers/{name}/start')
        docker('POST', f'/containers/{name}/wait')
        return run(f'docker logs {name}', check=False)


def allow(bridge, address, port, seconds=None):
    expires = None if seconds is None else int((time.time() + seconds) * 1000)
    return {'bridge': bridge, 'address': address, 'protocol': 'tcp', 'port': port, 'expiresAt': expires}


def expect(name, phase, wanted):
    lines = run(['docker', 'exec', name, 'python3', '-c', CONNECT, *wanted]).splitlines()
    for (target, open_), line in zip(wanted.items(), lines, strict=True):
        check(f"{phase}: {name} -> {target} is {'open' if open_ else 'blocked'}", line.startswith('open') == open_, line)


def hold(name):
    return subprocess.Popen(['docker', 'exec', name, 'python3', '-c', HOLD], stdout=subprocess.PIPE, text=True)


def main():
    topology()
    print('docker', start_docker(), flush=True)
    run(f"docker import {HERE / 'probe.tar'} probe:local")
    run(f"docker import -c 'ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin' {HERE / 'guard.tar'} {SPEC['image']}")
    bridge, (gateway, *_) = network('project')
    bridge6, gateways6 = network('project-v6', ipv6=True)
    build, _ = network('build')
    gateway6 = next(address for address in gateways6 if ':' in address)
    runtimes = ['runc', *(['runsc-project'] if GVISOR else [])]
    v4, v6 = [], []
    for index, runtime in enumerate(runtimes):
        container(f'v4-{runtime}', 'project', runtime, str(8100 + index))
        container(f'v6-{runtime}', 'project-v6', runtime)
        v4.append(f'v4-{runtime}')
        v6.append(f'v6-{runtime}')
    container('build-step', 'build', 'runc')
    # What `dns` in daemon.json gives every container.
    container('daemon-dns', 'project', 'runc', dns=DAEMON_DNS)
    time.sleep(6)
    # A bridge has this address only once a container is attached.
    link_local = run(f'ip -6 -o addr show dev {bridge6} scope link').split()[3].split('/')[0]
    sandbox, sandbox6 = v4[-1], v6[-1]
    peer = docker('GET', f'/containers/{v4[0]}/json')['NetworkSettings']['Networks']['project']['IPAddress']
    local = [f'{address}@9000' for address in (LAN, TEN, SEVENTEEN, VPN, METADATA)] + [f'{gateway}@9100', f'{HOST_LAN}@9100']
    local6 = [f'{ULA}@9000', f'{gateway6}@9100', f'{link_local}%eth0@9100']
    lan, public, public6 = f'{LAN}@9000', f'{PUBLIC}@9000', f'{PUBLIC6}@9000'

    # Without the guard every target answers. A dead receiver would otherwise pass as a block.
    expect(sandbox, 'unguarded', dict.fromkeys([*local, public], True))
    expect(sandbox6, 'unguarded', dict.fromkeys([*local6, public, public6], True))

    # Tables of project network protection, written by the host's newer nft. An nft in the
    # guard that cannot read them fails on every call, whatever its own rules are.
    run(f"nft -f {HERE / 'fence.nft'}")
    fence = run('nft list tables')
    guard = Guard([bridge, bridge6])
    guard.sync()
    for name in v4:
        expect(name, 'guarded', {**dict.fromkeys(local, False), public: True})
    for name in v6:
        expect(name, 'guarded', {**dict.fromkeys(local6, False), public: True, public6: True})
    check('tables of project network protection stay in place', all(line in run('nft list tables') for line in fence.splitlines()))
    refused = guard.sync()
    check('a refused attempt is reported with its real port', {
        'bridge': bridge, 'address': LAN, 'protocol': 'tcp', 'port': 9000} in refused)
    check('the Server account reaches the control socket', guard.access_as(1000) == 'connected')
    # An explicit refusal: a probe that never ran must not pass as one.
    check('another account does not', guard.access_as(2000) == 'refused')

    resolved = run(['docker', 'exec', v4[0], 'python3', '-c', 'import socket; print(socket.gethostbyname("nas.example"))'], check=False)
    check('Docker DNS works with a name server on the local network', resolved == LAN)
    lookup = ['docker', 'exec', 'daemon-dns', 'python3', '-c', 'import socket; print(socket.gethostbyname("nas.example"))']
    check('an unknown name server is refused', run(lookup, check=False) != LAN)
    settings = Path('/etc/docker/daemon.json')
    settings.parent.mkdir(exist_ok=True)
    original = json.loads(settings.read_text()) if settings.exists() else {}
    settings.write_text(json.dumps({**original, 'dns': [DAEMON_DNS]}))
    guard.sync()
    check('the name server from daemon.json is reachable', run(lookup, check=False) == LAN)
    settings.write_text(json.dumps(original))
    same = run(['docker', 'exec', sandbox, 'python3', '-c', f'import socket; socket.create_connection(("{peer}", 8000), 3); print("ok")'], check=False)
    check('containers of one project network reach each other', same == 'ok')
    for index in range(len(runtimes)):
        fetch = f"import urllib.request as u; print(u.urlopen('http://{HOST_LAN}:{8100 + index}/', timeout=6).status)"
        check(f'a published port answers the local network ({runtimes[index]})', run(['ip', 'netns', 'exec', 'lan', 'python3', '-c', fetch], check=False) == '200')

    guard.sync(allowed=[allow(bridge, LAN, 9000), allow(bridge, HOST_LAN, 9100), allow(bridge6, ULA, 9000)])
    expect(sandbox, 'allowed', {lan: True, f'{HOST_LAN}@9100': True, f'{VPN}@9000': False, f'{gateway}@9100': False})
    expect(sandbox6, 'allowed', {f'{ULA}@9000': True, f'{gateway6}@9100': False, lan: False})
    # Docker rewrites the destination of a published port; approvals name what was dialled.
    expect(sandbox6, 'published port', {f'{HOST_LAN}@8100': False})
    check('a published port is reported as dialled', any(x['address'] == HOST_LAN and x['port'] == 8100 for x in guard.sync()))

    guard.sync(allowed=[allow(bridge, LAN, 9001)])
    held = hold(sandbox)
    started = held.stdout.readline().strip() == 'ok'
    guard.sync(allowed=[])
    before = Path('/tmp/echo.log').read_bytes().count(b'\n')
    rest = held.communicate(timeout=60)[0]
    late = Path('/tmp/echo.log').read_bytes().count(b'\n') - before
    check('removing a rule ends its open connection', started and 'ended' in rest and late <= 1, f'{late} received later')
    guard.sync(allowed=[allow(bridge, LAN, 9001, seconds=12)])
    began = time.time()
    output = hold(sandbox).communicate(timeout=90)[0].split()
    check('a one-time approval ends by itself', output[:1] == ['ok'] and output[-1:] == ['ended'] and time.time() - began < 25, f'{len(output) - 1} messages')

    # Docker before 26 queries the host's name server from the container's own network.
    guard.sync(allowed=[], sandboxResolvers=[DAEMON_DNS])
    expect(sandbox, 'configured name servers', {f'{LAN}@53': True, f'{DAEMON_DNS}@53': True, lan: False})
    guard.sync(sandboxResolvers=[])
    expect(sandbox, 'other name server', {f'{DAEMON_DNS}@53': False})
    # The very change that replaces the rules must still report what they refused.
    expect(sandbox, 'before a change', {f'{TEN}@9000': False})
    check('a changed rule does not lose refused attempts', any(
        x['bridge'] == bridge and x['address'] == TEN for x in guard.sync(allowed=[allow(bridge, VPN, 9000)])))
    guard.sync(allowed=[], builds=[build])
    expect('build-step', 'image build', {f'{LAN}@53': True, lan: False, public: True})
    check('image builds never raise a request', all(x['bridge'] != build for x in guard.sync()))
    guard.sync(builds=[])

    guard.stop()
    expect(sandbox, 'guard stopped', {lan: False, public: True})
    run(f'nft delete table inet {TABLE}')
    expect(sandbox, 'rules removed', {lan: True})
    guard.start()
    expect(sandbox, 'guard restarted', {lan: False})
    run(f'nft delete table inet {TABLE}')
    guard.sync()
    expect(sandbox, 'next run', {lan: False})

    # After a reboot Docker starts sandboxes before the guard; the stored rules come first.
    guard.sync(allowed=[allow(bridge, TEN, 9000), allow(bridge, VPN, 9000, seconds=300)])
    check('the host can store the rules for a boot', guard.boot is True)
    # The stored unit needs the host's own nft; the Server warns when it is missing.
    Path('/usr/sbin/nft').rename('/usr/sbin/nft.away')
    guard.sync()
    check('a host without nft is reported', guard.boot is False)
    Path('/usr/sbin/nft.away').rename('/usr/sbin/nft')
    guard.sync()
    guard.stop()
    run(f'nft delete table inet {TABLE}')
    unit = Path('/etc/systemd/system/verity-local-network.service').read_text().splitlines()
    wanted = Path('/etc/systemd/system/multi-user.target.wants/verity-local-network.service')
    check('the boot unit is enabled and precedes Docker', wanted.is_symlink() and 'Before=docker.service' in unit)
    run(next(line.removeprefix('ExecStart=') for line in unit if line.startswith('ExecStart=')))
    expect(sandbox, 'booted', {lan: False, f'{TEN}@9000': True, f'{VPN}@9000': False, public: True})

    print('RESULT', 'failed: ' + ', '.join(FAILED) if FAILED else 'passed', flush=True)
    return 1 if FAILED else 0


if __name__ == '__main__':
    sys.exit(main())

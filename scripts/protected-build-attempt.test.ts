import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { protectedBuildAttemptDirectory } from '../packages/server/src/project-egress-build-host.js';
const helper = resolve('deploy/buildkit/protected-build-attempt');

describe('fixed protected build native helper', () => {
  it('rejects descriptors and commands before starting any child process', () => {
    const evidence = execFileSync(
      'python3',
      [
        '-c',
        `
import copy, hashlib, json, runpy
m = runpy.run_path(${JSON.stringify(helper)})
g = m['run'].__globals__
ref = 'ghcr.io/example/feature@sha256:' + 'a' * 64
request = {'projectId':'project-a','attemptId':'11111111-1111-4111-8111-111111111111','snapshot':'attempt-abc/verity-build-xyz','image':'verity-devc-repo:'+'a'*12,'noCache':False}
descriptor = {'version':1,'request':request,'additionalFeatures':ref}
identity = hashlib.sha256((request['projectId']+'\\0'+request['attemptId']).encode()).hexdigest()
g['check'] = lambda: {'nodeFeature':ref,'additionalFeatures':[ref]}
g['trusted'] = lambda path, directory=False: path
calls = []
g['subprocess'].run = lambda *args, **kwargs: calls.append(args)
g['subprocess'].Popen = lambda *args, **kwargs: calls.append(args)
results = []
for change in ['command','feature','image','identity','cache-type']:
    value = copy.deepcopy(descriptor)
    if change == 'command': value['command'] = 'reboot'
    if change == 'feature': value['additionalFeatures'] = 'ghcr.io/untrusted/feature:latest'
    if change == 'image': value['request']['image'] = '--privileged'
    if change == 'identity': value['request']['projectId'] = 'another-project'
    if change == 'cache-type': value['request']['noCache'] = 'false'
    g['load'] = lambda path: value
    try: m['run'](identity)
    except (ValueError, TypeError): results.append(change)
    else: raise AssertionError(change)
assert not calls, calls
print(json.dumps(results))
`,
      ],
      { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } },
    );
    expect(JSON.parse(evidence)).toEqual(['command', 'feature', 'image', 'identity', 'cache-type']);
  });
  it('requires actual host toolchain files rather than reporting generic readiness', () => {
    const result = execFileSync(
      'python3',
      [
        '-c',
        `
import runpy
m = runpy.run_path(${JSON.stringify(helper)})
g = m['check'].__globals__
g['trusted'] = lambda path, directory=False: (_ for _ in ()).throw(ValueError('missing pinned toolchain'))
g['os'].geteuid = lambda: 0
try: m['check']()
except ValueError: print('unavailable')
else: raise AssertionError('false readiness')
`,
      ],
      { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } },
    );
    expect(result.trim()).toBe('unavailable');
  });
  it('rejects an empty signed feature whitelist instead of advertising build readiness', () => {
    const result = execFileSync(
      'python3',
      [
        '-c',
        `
import runpy
m = runpy.run_path(${JSON.stringify(helper)})
g = m['check'].__globals__
g['trusted'] = lambda path, directory=False: path
g['os'].geteuid = lambda: 0
g['load'] = lambda path: {'nodeFeature':'ghcr.io/example/node@sha256:'+'a'*64,'additionalFeatures':[],'nodeOptions':{'version':'26.14.0'},'toolkitOptions':{'installRunnerSupervisor':True}}
try: m['check']()
except ValueError: print('unavailable')
else: raise AssertionError('empty whitelist falsely accepted')
`,
      ],
      { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } },
    );
    expect(result.trim()).toBe('unavailable');
  });
  it('uses a private metadata daemon endpoint and never imports through the host Engine', () => {
    const source = readFileSync(helper, 'utf8');
    expect(source).toContain("'DOCKER_HOST': 'unix://' + str(directory / 'd')");
    expect(source).toContain("'--host', env['DOCKER_HOST']");
    expect(source).toContain("'unix://' + str(directory / 'b')");
    expect(source).toContain("'type=docker,dest=' + str(directory / 'image.tar')");
    expect(source).not.toContain("['/usr/bin/docker', 'load'");
  });
});

it('DNS forwards only a bounded canonical name over the private Unix channel', () => {
  const result = execFileSync(
    'python3',
    [
      '-c',
      `
import json, runpy, struct
m = runpy.run_path(${JSON.stringify(helper)})
g = m['dns_answer'].__globals__
requests = []
class Connection:
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def settimeout(self, value): pass
    def connect(self, path): assert path == '/fixed/dns.sock'
    def sendall(self, data): requests.append(json.loads(data))
    def recv(self, count): return b'{"addresses":["203.0.113.7","2001:db8::7"],"ttlSeconds":3}\\n'
def connect(family, kind):
    assert family == g['socket'].AF_UNIX and kind == g['socket'].SOCK_STREAM
    return Connection()
g['socket'].socket = connect
name = b'\\x08registry\\x05npmjs\\x03org\\x00'
for kind, size in [(1,4),(28,16)]:
    query = struct.pack('!6H', 42, 0x100, 1,0,0,0) + name + struct.pack('!HH',kind,1)
    answer = m['dns_answer'](query, '/fixed/dns.sock')
    header = struct.unpack('!6H', answer[:12])
    assert header[3] == 1 and header[1] & 15 == 0
    assert len(answer) == len(query) + 12 + size
assert requests == [{'name':'registry.npmjs.org'}]*2
print('bounded private DNS')
`,
    ],
    { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } },
  );
  expect(result.trim()).toBe('bounded private DNS');
});

it('DNS rejects arbitrary socket output, compression pointers and unsupported records', () => {
  const result = execFileSync(
    'python3',
    [
      '-c',
      `
import runpy, struct
m = runpy.run_path(${JSON.stringify(helper)})
g = m['dns_answer'].__globals__
called = []
class Connection:
    def __enter__(self): return self
    def __exit__(self,*args): pass
    def settimeout(self, value): pass
    def connect(self,path): pass
    def sendall(self,data): pass
    def recv(self,count): return b'{"addresses":["1.2.3.4"],"ttlSeconds":999999}\\n'
def connect(*args): called.append(args); return Connection()
g['socket'].socket = connect
name=b'\\x07example\\x03com\\x00'
header=struct.pack('!6H',42,0x100,1,0,0,0)
try: m['dns_answer'](header+name+struct.pack('!HH',1,1),'/fixed/dns.sock')
except ValueError: pass
else: raise AssertionError('unbounded TTL')
called.clear()
answer=m['dns_answer'](header+name+struct.pack('!HH',16,1),'/fixed/dns.sock')
assert struct.unpack('!6H',answer[:12])[3] == 0 and not called
try: m['dns_answer'](header+b'\\xc0\\x0c'+struct.pack('!HH',1,1),'/fixed/dns.sock')
except ValueError: pass
else: raise AssertionError('compression accepted')
print('denied')
`,
    ],
    { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } },
  );
  expect(result.trim()).toBe('denied');
});

it('gives each daemon and CNI child the system networking utility search path', () => {
  const output = execFileSync(
    'python3',
    [
      '-c',
      `
import ast, pathlib
source=ast.parse(pathlib.Path(${JSON.stringify(helper)}).read_text())
run=next(node for node in source.body if isinstance(node,ast.FunctionDef) and node.name=='run_attempt')
value=next(node.value for node in ast.walk(run) if isinstance(node,ast.Assign) and any(isinstance(target,ast.Name) and target.id=='env' for target in node.targets))
env=eval(compile(ast.Expression(value),'<helper-env>','eval'),{'TOOLS':pathlib.Path('/fixed/toolchain'),'directory':pathlib.Path('/fixed/attempt'),'config_dir':pathlib.Path('/fixed/config')})
assert {'/usr/sbin','/sbin'}.issubset(set(env['PATH'].split(':')))
for node in ast.walk(run):
    if isinstance(node,ast.Call) and isinstance(node.func,ast.Attribute) and node.func.attr=='Popen':
        assert any(arg.arg=='env' and isinstance(arg.value,ast.Name) and arg.value.id=='env' for arg in node.keywords)
print('network-tools-inherited')
`,
    ],
    { encoding: 'utf8' },
  );
  expect(output.trim()).toBe('network-tools-inherited');
});

it('keeps every native Unix socket pathname within the Linux address limit', () => {
  const directory = protectedBuildAttemptDirectory({
    projectId: 'a'.repeat(128),
    attemptId: 'b'.repeat(128),
  });
  const source = readFileSync(helper, 'utf8');
  const sockets = [...source.matchAll(/directory \/ '([^']+)'/gu)]
    .map((match) => match[1]!)
    .filter((name) => ['n', 'd', 'b', 'o'].includes(name) || name.endsWith('.sock'));
  expect(new Set(sockets).size).toBe(4);
  for (const name of sockets)
    expect(Buffer.byteLength(directory + '/' + name)).toBeLessThanOrEqual(107);
  const host = readFileSync(resolve('packages/server/src/project-egress-build-host.ts'), 'utf8');
  const dnsName = /const path = join\(folder\(request\), '([^']+)'\)/u.exec(host)![1]!;
  expect(source).toContain("start_dns(directory / '" + dnsName + "')");
  expect(Buffer.byteLength(directory + '/' + dnsName)).toBeLessThanOrEqual(107);
});

it('handles private resolver targets and preserves early setup failures without host mutations', () => {
  execFileSync('python3', ['scripts/probes/project-egress/test_protected_build_resolver.py'], {
    stdio: 'pipe',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
});

it('records a bounded redacted daemon tail and distinguishes exit, signal, and readiness timeout', () => {
  const result = execFileSync(
    'python3',
    [
      '-c',
      `
import base64, collections, json, runpy, subprocess, sys, tempfile
from pathlib import Path
m = runpy.run_path(${JSON.stringify(helper)})
limit = m['DAEMON_TAIL_LIMIT']
credential = b'user:sample-token'
encoded = base64.b64encode(credential)
child = subprocess.Popen([sys.executable, '-c',
    "import os, sys; os.write(2, b'x' * 40000 + bytes([10]) + sys.argv[1].encode() + bytes([10])); raise SystemExit(7)",
    b' '.join([credential, b'sample-token', encoded]).decode()], stderr=subprocess.PIPE)
tail = collections.deque(maxlen=limit)
m['drain_daemon_stderr'](child.stderr, tail)
assert child.wait() == 7
assert len(tail) == limit
auth = {'auths': {'ghcr.io': {'auth': encoded.decode()}}}
clean = m['daemon_diagnostic']('dockerd', bytes(tail), auth)
assert clean.startswith(b'dockerd stderr:')
assert b'x' * 30 not in clean
assert b'sample-token' not in clean and encoded not in clean
assert clean.count(b'[redacted]') == 3
class Signaled:
    def poll(self):
        return -15
details = []
with tempfile.TemporaryDirectory() as root:
    directory = Path(root)
    for daemons in [[('dockerd', child)], [('buildkitd', Signaled())], []]:
        try:
            m['wait_for_daemons'](directory, daemons, timeout=0)
        except m['DaemonFailure'] as error:
            details.append(error.detail)
            if len(details) == 1:
                m['record_failure'](directory, 'daemon_ready', error, clean)
                log = directory / 'build.log'
                assert log.stat().st_mode & 0o777 == 0o600
                assert log.read_bytes().endswith(clean)
        else:
            raise AssertionError('unexpected daemon readiness')
print(json.dumps(details))
`,
    ],
    { encoding: 'utf8' },
  );
  expect(JSON.parse(result)).toEqual([
    'daemon_exit=dockerd:exit=7',
    'daemon_exit=buildkitd:signal=15',
    'daemon_timeout',
  ]);
});

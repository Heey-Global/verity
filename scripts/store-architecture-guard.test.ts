import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  checkStoreArchitecture,
  settingsCompatibilityProblems,
  googleConnectionCompatibilityProblems,
  projectCompatibilityProblems,
  eventDataCompatibilityProblems,
  sessionTurnCompatibilityProblems,
  eventWriteCompatibilityProblems,
  sessionMoveCompatibilityProblems,
  compareBaseline,
  compareImplementations,
  facadeImplementations,
  workspaceCompatibilityProblems,
  automationCompatibilityProblems,
  hasFacadeAutomation,
  storeImportViolations,
} from './store-architecture-guard.mjs';

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('checks the actual facade, migration debt and import graph', () => {
  expect(checkStoreArchitecture(process.cwd())).toEqual([]);
});

it('accepts parameter forwarding and detects logic hidden in a return expression', () => {
  expect(
    facadeImplementations('class EventStore { read(id: string) { return this.events.read(id); } }'),
  ).toEqual({});
  expect(
    facadeImplementations(
      'class EventStore { read(id: string) { return this\n.events.read(id); } }',
    ),
  ).toEqual({});
  for (const body of [
    'return this.db.selectFrom("events");',
    'if (id) return this.events.read(id);',
    'return this.events.read(id.trim());',
    'return this.events?.read(id);',
    'return this.events.read?.(id);',
    'return this?.events.read(id);',
  ]) {
    expect(
      Object.keys(facadeImplementations('class EventStore { read(id: string) { ' + body + ' } }')),
    ).toEqual(['read']);
  }
});

it.each(['appId, sessionId', 'sessionId', 'sessionId, sessionId'])(
  'rejects forwarding that changes the argument list to %s',
  (argumentsText) => {
    const source =
      'class EventStore { read(sessionId, appId) { return this.events.read(' +
      argumentsText +
      '); } }';
    expect(Object.keys(facadeImplementations(source))).toEqual(['read']);
  },
);

it('only accepts the facade receiver for the named session cleanup forwarding call', () => {
  const source = (call: string) =>
    'class EventStore { finishSessionDeletionCleanup(id: string) { return ' + call + '; } }';

  expect(
    facadeImplementations(source('this.sessionLifecycle.finishSessionDeletionCleanup(id, this)')),
  ).toEqual({});
  expect(
    facadeImplementations(
      source('this /* receiver */ .sessionLifecycle.finishSessionDeletionCleanup(id, this)'),
    ),
  ).toEqual({});
  for (const call of [
    'this.sessionLifecycle.finishSessionDeletionCleanup(id, {})',
    'this.sessionLifecycle.finishSessionDeletionCleanup(id.trim(), this)',
    'this.otherStore.finishSessionDeletionCleanup(id, this)',
  ]) {
    expect(Object.keys(facadeImplementations(source(call)))).toEqual([
      'finishSessionDeletionCleanup',
    ]);
  }
});

it('checks computed method names and rest forwarding', () => {
  expect(
    facadeImplementations('class EventStore { read(...ids) { return this.events.read(...ids); } }'),
  ).toEqual({});
  expect(
    Object.keys(
      facadeImplementations('class EventStore { read(...ids) { return this.events.read(ids); } }'),
    ),
  ).toEqual(['read']);
  expect(
    Object.keys(
      facadeImplementations(
        'class EventStore { [registerLookup()](id) { return this.events.read(id); } }',
      ),
    ),
  ).toEqual(['[registerLookup()]']);
});

it('checks decorators and computed names on fields without initializers', () => {
  const source =
    'class EventStore { @registerLookup accessor lookup!: Lookup; [registerField()]!: string; }';
  expect(Object.keys(facadeImplementations(source))).toEqual(['lookup', '[registerField()]']);
});

it('allows the Workspace store to resolve the current Google account store', () => {
  const source = (accounts: string) =>
    'class EventStore { workspace = new GoogleWorkspaceStore(() => this.db, ' + accounts + '); }';
  expect(facadeImplementations(source('() => this.googleAccounts'))).toEqual({});
  expect(Object.keys(facadeImplementations(source('() => this.googleAccounts.get(id)')))).toEqual([
    'workspace',
  ]);
});

it('allows the project repository store to forward project lookup', () => {
  const source = (lookup: string) =>
    'class EventStore { repositories = new ProjectRepositoryStore(() => this.db, ' +
    lookup +
    '); }';
  expect(facadeImplementations(source('(id) => this.getProject(id)'))).toEqual({});
  for (const lookup of [
    '(id) => this.getProject(otherId)',
    '(id) => this.deleteProject(id)',
    '(id) => this.getProject?.(id)',
    '(id = defaultId) => this.getProject(id)',
  ]) {
    expect(Object.keys(facadeImplementations(source(lookup)))).toEqual(['repositories']);
  }
});

it('allows the event history store to forward backward page reads in order', () => {
  const source = (read: string) =>
    'class EventStore { history = new EventHistoryStore(() => this.db, ' + read + '); }';
  expect(
    facadeImplementations(
      source('(id, limit, before) => this.getEventsBeforeSeq(id, limit, before)'),
    ),
  ).toEqual({});
  expect(
    Object.keys(
      facadeImplementations(
        source('(id, limit, before) => this.getEventsBeforeSeq(id, before, limit)'),
      ),
    ),
  ).toEqual(['history']);
});

it('allows the event history store to forward full-log reads without overriding the cursor', () => {
  const source = (read: string) =>
    'class EventStore { history = new EventHistoryStore(() => this.db, ' +
    '(id, limit, before) => this.getEventsBeforeSeq(id, limit, before), ' +
    read +
    '); }';
  expect(facadeImplementations(source('(id, after) => this.getEventsAfter(id, after)'))).toEqual(
    {},
  );
  expect(
    Object.keys(facadeImplementations(source('(id, after) => this.getEventsAfter(id, 0)'))),
  ).toEqual(['history']);
});

it('allows Google connections to forward their session and project lookups', () => {
  const source = (contacts: string) => `
    class EventStore {
      connections = new GoogleConnectionStore(
        () => this.db,
        () => this.googleAccounts,
        (id) => this.getSession(id),
        (id, service) => this.getProjectGoogleConnection(id, service),
        (id, user) => this.getSessionGmailConnection(id, user),
        (id, user) => this.getSessionCalendarConnection(id, user),
        ${contacts},
      );
    }
  `;
  expect(
    facadeImplementations(source('(id, user) => this.getSessionContactsConnection(id, user)')),
  ).toEqual({});
  expect(
    Object.keys(
      facadeImplementations(source('(id, user) => this.getSessionContactsConnection(user, id)')),
    ),
  ).toEqual(['connections']);
});

it('requires the turn record store to pass the session and prompt sequence in order', () => {
  const source = (args: string) => `
    class EventStore {
      turns = new TurnRecordStore(
        () => this.db,
        (id) => this.isSessionDeleting(id),
        () => this.listRunningTurns(),
        (id, seq) => this.promptInitiatorAt(${args}),
      );
    }
  `;
  expect(facadeImplementations(source('id, seq'))).toEqual({});
  expect(Object.keys(facadeImplementations(source('seq, id')))).toEqual(['turns']);
});

it('allows the project lifecycle store to forward reads and receive the change feed', () => {
  const source = (feed: string) => `
    class EventStore {
      lifecycle = new ProjectLifecycleStore(
        () => this.db,
        (id) => this.getProject(id),
        ${feed},
        () => this.listProjects(),
        (owner, repo, connection) => this.listProjectsByOwnerRepo(owner, repo, connection),
      );
    }
  `;
  expect(facadeImplementations(source('this.projectChanges'))).toEqual({});
  expect(Object.keys(facadeImplementations(source('this.otherFeed')))).toEqual(['lifecycle']);
});

it.each([
  ['new ProjectChangeFeed()', []],
  ['new ProjectChangeFeed(register())', ['wiring']],
  ['new MessageProjectionStore()', ['wiring']],
  [
    'new MessageProjectionStore(() => this.db, () => this.listSessions(), () => this.scheduleMessageProjection(), () => this.db)',
    ['wiring'],
  ],
  [
    'new MessageProjectionStore(() => this.db, () => this.listSessions(), () => this.scheduleMessageProjection())',
    [],
  ],
  [
    'new MessageProjectionStore(() => this.db, () => this.listSessions(), () => this.scheduleMessageProjection(true))',
    ['wiring'],
  ],
  [
    'new MessageProjectionStore(() => this.db, () => this.listSessions(), async () => this.scheduleMessageProjection())',
    ['wiring'],
  ],
])('checks the project feed and message projection wiring: %s', (initializer, expected) => {
  expect(
    Object.keys(facadeImplementations(`class EventStore { readonly wiring = ${initializer}; }`)),
  ).toEqual(expected);
});

it.each(['', 'static readonly '])(
  'requires a readonly instance project change feed (%s)',
  (modifiers) => {
    const source = `class EventStore { ${modifiers}projectChanges = new ProjectChangeFeed(); }`;
    expect(Object.keys(facadeImplementations(source))).toEqual(['projectChanges']);
  },
);

it.each([
  ['get store(): SessionMoveStore { return new SessionMoveStore(this.db); }', []],
  ['get store(): GoogleAccountStore { return new GoogleAccountStore(this.db, this.cipher); }', []],
  [
    'get store(): ForgeConnectionStore { return new ForgeConnectionStore(this.db, this.cipher, (action) => this.egressDestinationMutation(action)); }',
    [],
  ],
  [
    'get store(): ForgeConnectionStore { return new ForgeConnectionStore(this.db, this.cipher); }',
    ['store'],
  ],
  ['get store(): ForgeStore { return new ForgeStore(this.db, this.cipher); }', ['store']],
  ['static get store(): SessionMoveStore { return new SessionMoveStore(this.db); }', ['store']],
  ['get store(): SessionMoveStore { touch(); return new SessionMoveStore(this.db); }', ['store']],
  ['get store(): SessionMoveStore { return new SessionMoveStore(this.rootDb); }', ['store']],
  [
    'get store(): SessionMoveStore { return new SessionMoveStore(this.db, createCipher()); }',
    ['store'],
  ],
  ['get store(): SessionMoveStore { return new OtherStore(this.db); }', ['store']],
  [
    'get store(): ForgeConnectionStore { return new ForgeConnectionStore(this.db, this.cipher, (action) => this.egressDestinationMutation(wrap(action))); }',
    ['store'],
  ],
])('checks transaction-bound store getter wiring: %s', (getter, expected) => {
  expect(Object.keys(facadeImplementations(`class EventStore { ${getter} }`))).toEqual(expected);
});

it.each([
  'private readonly store = new SessionLifecycleStore(() => this.db, CALLBACK);',
  'get store(): SessionMoveStore { return new SessionMoveStore(this.db, CALLBACK); }',
])('accepts only direct session expiry forwarding in %s', (member) => {
  const callback =
    '(tx, projectId, sessionId) => this.projectEgress.expireSession(tx, projectId, sessionId)';
  const inspect = (forwarder: string) =>
    Object.keys(
      facadeImplementations(`class EventStore { ${member.replace('CALLBACK', forwarder)} }`),
    );
  expect(inspect(callback)).toEqual([]);
  expect(
    inspect(callback.replace('expireSession(tx, projectId', 'expireSession(tx, wrap(projectId)')),
  ).toEqual(['store']);
});

it('accepts only direct transaction-aware database wiring', () => {
  const imported = "import { egressDestinationDb } from './egress-destination-mutation.js';";
  const getter = 'private get db() { return egressDestinationDb(this.rootDb); }';
  const inspect = (body: string, imports = imported) =>
    Object.keys(facadeImplementations(`${imports} class EventStore { ${body} }`));

  expect(inspect(getter)).toEqual([]);
  expect(inspect(getter, '')).toEqual(['db']);
  expect(
    inspect(getter, imported.replace('./egress-destination-mutation.js', './other.js')),
  ).toEqual(['db']);
  expect(inspect(getter.replace('egressDestinationDb(this.rootDb)', 'this.rootDb'))).toEqual([
    'db',
  ]);
  expect(inspect(getter.replace('this.rootDb', 'readRootDb()'))).toEqual(['db']);
  expect(inspect(getter.replace('private', 'private static'))).toEqual(['db']);
});

it('allows event write wiring and rejects callbacks that change forwarded arguments', () => {
  const source = `class EventStore {
    private readonly eventWriteStore = new EventWriteStore({
      currentDb: () => this.db,
      isSessionDeleting: (id) => this.isSessionDeleting(id),
      externalizeToolResult: (event) => this.externalizeToolResult(event),
      enqueuePersistedMessageEvent: (id, seq, at, event) =>
        this.enqueuePersistedMessageEvent(id, seq, at, event),
      scheduleMessageProjection: () => this.scheduleMessageProjection(),
    });
    protected get eventWrites() { return this.eventWriteStore; }
  }`;
  expect(facadeImplementations(source)).toEqual({});
  expect(
    Object.keys(
      facadeImplementations(source.replace('(id, seq, at, event),', '(id, at, seq, event),')),
    ),
  ).toEqual(['eventWriteStore']);
  expect(
    Object.keys(
      facadeImplementations(
        source.replace('return this.eventWriteStore;', 'return createStore();'),
      ),
    ),
  ).toEqual(['eventWrites']);
});

it('allows plan implementation to use the existing append and projection stores', () => {
  const source = (store: string, projection: string) =>
    'class EventStore { plan = new ' +
    store +
    '(() => this.db, () => this.cipher, () => this.eventWrites, ' +
    projection +
    '); }';
  expect(
    facadeImplementations(source('PlanImplementationStore', '() => this.messageProjection')),
  ).toEqual({});
  expect(
    Object.keys(facadeImplementations(source('OtherStore', '() => this.messageProjection'))),
  ).toEqual(['plan']);
});

it.each([
  'class EventStore { [register()] = new EventSnapshotStore(() => this.db); }',
  'class EventStore { @register field = new EventSnapshotStore(() => this.db); }',
  '@register class EventStore {}',
  'class EventStore extends register() {}',
  'class EventStore extends BaseStore {}',
])('detects executable wiring in %s', (source) => {
  expect(Object.keys(facadeImplementations(source))).toHaveLength(1);
});

it('detects executable defaults in forwarding methods and fingerprints retained defaults', () => {
  const source = (value: string) =>
    'class EventStore { read(id = ' + value + ') { return this.events.read(id); } }';
  const original = facadeImplementations(source('this.db.selectFrom("events")'));
  expect(Object.keys(original)).toEqual(['read']);
  expect(compareImplementations(facadeImplementations(source('1')), original)).toHaveLength(1);
});

it('detects query closures in fields and top-level helpers', () => {
  const result = facadeImplementations(
    'function query() { return db.selectFrom("events"); } class EventStore { query = () => db.selectFrom("events"); }',
  );
  expect(Object.keys(result)).toEqual(['query', 'module: query']);
});

it('detects line breaks that change return semantics', () => {
  const original = facadeImplementations('class EventStore { read() { return 1; } }');
  const changed = facadeImplementations('class EventStore { read() { return\n1; } }');
  expect(compareImplementations(changed, original)).toHaveLength(1);
});

it('rejects changes to retained implementations and requires retired exceptions to disappear', () => {
  const old = facadeImplementations('class EventStore { read() { return 1; } }');
  const changed = facadeImplementations('class EventStore { read() { return 2; } }');
  expect(compareImplementations(changed, old)).toHaveLength(1);
  expect(compareImplementations({}, old)).toHaveLength(1);
  expect(compareBaseline(changed, old)).toHaveLength(1);
  expect(compareBaseline({ extra: 'hash' }, old)).toHaveLength(1);
  expect(compareBaseline({}, old)).toEqual([]);
});

it.each([
  "import type { EventStore } from './store.js';",
  "export * from './store.js';",
  "const target = './store.js'; import(target);",
  "import './index.js';",
  "import './index.js'; import './store.js';",
])('rejects a store domain back-import through %s', (statement) => {
  const root = mkdtempSync(join(tmpdir(), 'store-imports-'));
  roots.push(root);
  const files = {
    'packages/server/tsconfig.json':
      '{"compilerOptions":{"module":"NodeNext","moduleResolution":"NodeNext"},"include":["src/**/*.ts"]}',
    'packages/server/src/entry.ts': 'export {};',
    'packages/store/tsconfig.json':
      '{"compilerOptions":{"module":"NodeNext","moduleResolution":"NodeNext"},"include":["src/**/*.ts"]}',
    'packages/store/package.json': '{"name":"@verity/store","type":"module"}',
    'packages/store/src/store.ts': 'export class EventStore {}',
    'packages/store/src/index.ts': "export * from './store.js';",
    'packages/store/src/domain.ts': statement,
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  const targets = ['index', 'store'].filter((name) => statement.includes('./' + name + '.js'));
  expect(storeImportViolations(root, Object.keys(files))).toEqual(
    targets.map((name) => 'packages/store/src/domain.ts -> packages/store/src/' + name + '.ts'),
  );
});

it('accepts a constructor that only wires stores', () => {
  const source = `
    import { SessionAutomationCompatibility } from './session-automation-compatibility.js';
    class EventStore extends SessionAutomationCompatibility {
      private readonly tasks: TaskStore;
      private readonly scheduling: SchedulingStore;
      private readonly sessions: SessionAutomationStore;
      private readonly veritySettings: VeritySettingsStore;
      constructor(
        private readonly rootDb: Kysely<Database>,
        private readonly cipher: SecretCipher = createPassthroughCipher(),
      ) {
        super();
        this.tasks = new TaskStore(rootDb, cipher);
        this.scheduling = new SchedulingStore(rootDb, cipher);
        this.sessions = new SessionAutomationStore(rootDb);
        this.veritySettings = new VeritySettingsStore(
          () => this.db,
          cipher,
          (action) => this.egressDestinationMutation(action),
          (token, transaction) => this.dopplerConnections.setLegacyToken(token, transaction),
        );
      }
    }
  `;
  expect(facadeImplementations(source)).toEqual({});
  for (const [before, after] of [
    ['super();', 'super(); register();'],
    [
      'readonly sessions: SessionAutomationStore;',
      'readonly sessions: SessionAutomationStore = new SessionAutomationStore();',
    ],
    ['this.sessions =', 'this.unknown ='],
    ['this.sessions = new SessionAutomationStore(rootDb);', ''],
    ['super();', 'super(); this.sessions = new SessionAutomationStore(rootDb);'],
    ['super();', 'super(rootDb);'],
    ['new TaskStore(rootDb, cipher)', 'new TaskStore(rootDb)'],
    ['new SchedulingStore(rootDb, cipher)', 'new SchedulingStore(rootDb)'],
    ['createPassthroughCipher()', 'createPassthroughCipher(loadKey())'],
    ['new SessionAutomationStore(rootDb)', 'new SessionAutomationStore(resolveDb(rootDb))'],
    ['() => this.db', '() => this.rootDb'],
    ['this.egressDestinationMutation(action)', 'this.egressDestinationMutation(wrap(action))'],
    ['(token, transaction),', '(transaction, token),'],
    ['this.dopplerConnections.setLegacyToken', 'this.otherStore.setLegacyToken'],
  ]) {
    expect(Object.keys(facadeImplementations(source.replace(before, after)))).toEqual([
      'constructor',
    ]);
  }
});

it('requires removal of a retired constructor exception', () => {
  expect(compareImplementations({}, { constructor: 'previous fingerprint' })).toEqual([
    'Remove retired facade exception: constructor',
  ]);
});

it('detects generator methods that defer the call until iteration', () => {
  const source = 'class EventStore { *read(id) { return this.events.read(id); } }';
  expect(Object.keys(facadeImplementations(source))).toEqual(['read']);
});

it('detects queries through the raw database handle', () => {
  expect(
    Object.keys(
      facadeImplementations(
        'class EventStore { query(table) { return this.rootDb.selectFrom(table); } }',
      ),
    ),
  ).toEqual(['query']);
});

it('allows only the explicitly imported workspace compatibility base', () => {
  const declaration = 'class EventStore extends SessionAutomationCompatibility {}';
  const imported =
    "import { SessionAutomationCompatibility } from './session-automation-compatibility.js';";
  expect(facadeImplementations(imported + declaration)).toEqual({});
  for (const prefix of [
    '',
    "import { SessionAutomationCompatibility } from './other.js';",
    "import type { SessionAutomationCompatibility } from './session-automation-compatibility.js';",
    "import { Other as SessionAutomationCompatibility } from './session-automation-compatibility.js';",
  ]) {
    expect(Object.keys(facadeImplementations(prefix + declaration))).toHaveLength(1);
  }
  expect(
    Object.keys(
      facadeImplementations(
        imported +
          'class EventStore extends SessionAutomationCompatibility { read() { return 1; } }',
      ),
    ),
  ).toEqual(['read']);
});

it('preserves the constructor fingerprint only for an argument-free compatibility super call', () => {
  const original = facadeImplementations('class EventStore { constructor(db) { this.db = db; } }');
  const prefix =
    "import { SessionAutomationCompatibility } from './session-automation-compatibility.js';";
  const source = (call: string) =>
    prefix +
    'class EventStore extends SessionAutomationCompatibility { constructor(db) { ' +
    call +
    '; this.db = db; } }';
  expect(facadeImplementations(source('super()'))).toEqual(original);
  expect(facadeImplementations(source('super(work())'))).not.toEqual(original);
  expect(facadeImplementations(source('work()'))).not.toEqual(original);
});

it('rejects executable changes in the approved workspace compatibility surface', () => {
  const source = readFileSync('packages/store/src/google-workspace-compatibility.ts', 'utf8');
  expect(workspaceCompatibilityProblems(source)).toEqual([]);
  for (const member of [
    'constructor() { register(); }',
    'state = register();',
    'unrelated() { return this.googleWorkspace.listGoogleSlideImageCleanups(); }',
    'static { register(); }',
  ]) {
    const changed = source.replace(
      'export abstract class GoogleWorkspaceCompatibility {',
      'export abstract class GoogleWorkspaceCompatibility { ' + member,
    );
    expect(workspaceCompatibilityProblems(changed)).toHaveLength(1);
  }
  expect(
    workspaceCompatibilityProblems(
      source.replace(
        'return this.claimGoogleSlideInvocation(input);',
        'return this.googleWorkspace.claimGoogleSlideInvocation(input);',
      ),
    ),
  ).toHaveLength(1);
});

it('compares the compatibility source against the merge base independently of the approved hash', () => {
  const current = `export abstract class GoogleWorkspaceCompatibility {
    async claimGoogleWorkspaceInvocation(input: unknown) {
      return this.claimGoogleSlideInvocation(input);
    }
  }`;
  expect(workspaceCompatibilityProblems(current, current)).toEqual([]);
  const previous = current.replace(
    'return this.claimGoogleSlideInvocation(input);',
    'return this.googleWorkspace.claimGoogleSlideInvocation(input);',
  );
  expect(workspaceCompatibilityProblems(current, previous)).toEqual([
    'Workspace compatibility: Facade exception added or changed: claimGoogleWorkspaceInvocation',
  ]);
});

it('allows compatibility retirement and erased type changes', () => {
  const current = readFileSync('packages/store/src/google-workspace-compatibility.ts', 'utf8');
  expect(workspaceCompatibilityProblems('', current)).toEqual([]);
  expect(
    workspaceCompatibilityProblems(
      current.replace('sessionId: string', 'sessionId: SessionId'),
      current,
    ),
  ).toEqual([]);
  const retired = current.replace(/ {2}async getSessionSlideDeck[\s\S]*?\n {2}}\n/, '');
  expect(retired).not.toBe(current);
  expect(workspaceCompatibilityProblems(retired, current)).toEqual([]);
});

it('retains unused value imports in the guarded runtime surface', () => {
  const current = readFileSync('packages/store/src/google-workspace-compatibility.ts', 'utf8');
  expect(
    workspaceCompatibilityProblems("import { register } from './side-effects.js';\n" + current),
  ).toHaveLength(1);
});

it('rejects reintroducing compatibility methods after full retirement', () => {
  const current = readFileSync('packages/store/src/google-workspace-compatibility.ts', 'utf8');
  expect(workspaceCompatibilityProblems('', current)).toEqual([]);
  expect(workspaceCompatibilityProblems(current, '').length).toBeGreaterThan(0);
});

it('guards automation runtime members, imports and inheritance while allowing retirement', () => {
  const current = readFileSync('packages/store/src/session-automation-compatibility.ts', 'utf8');
  expect(automationCompatibilityProblems(current, current)).toEqual([]);
  expect(automationCompatibilityProblems('', current)).toEqual([]);
  expect(automationCompatibilityProblems(current, '').length).toBeGreaterThan(0);
  expect(
    automationCompatibilityProblems(
      current.replace('sessionId: string', 'sessionId: SessionId'),
      current,
    ),
  ).toEqual([]);
  for (const member of [
    'constructor() { super(); register(); }',
    'state = register();',
    'static { register(); }',
    'extra() { return 1; }',
  ]) {
    const changed = current.replace(
      'extends GoogleWorkspaceCompatibility {',
      'extends GoogleWorkspaceCompatibility { ' + member,
    );
    expect(automationCompatibilityProblems(changed).length).toBeGreaterThan(0);
  }
  expect(
    automationCompatibilityProblems(
      current.replace('extends GoogleWorkspaceCompatibility', 'extends Other'),
    ).length,
  ).toBeGreaterThan(0);
  expect(
    automationCompatibilityProblems(
      current.replace('./google-workspace-compatibility.js', './other.js'),
    ).length,
  ).toBeGreaterThan(0);
  expect(
    automationCompatibilityProblems("import { register } from './side-effects.js';\n" + current)
      .length,
  ).toBeGreaterThan(0);
  expect(
    automationCompatibilityProblems(
      current.replace(
        "import { GoogleWorkspaceCompatibility } from './google-workspace-compatibility.js';",
        '',
      ),
    ).length,
  ).toBeGreaterThan(0);
  const retired = current.replace(/ {2}async getSessionAutomation\([\s\S]*?\n {2}}\n/, '');
  expect(retired).not.toBe(current);
  expect(automationCompatibilityProblems(retired, current)).toEqual([]);
});

it('requires a real EventStore method before allowing the initial automation extraction', () => {
  expect(
    hasFacadeAutomation(
      'class EventStore { async setSessionAutomation(input) { return this.sessionAutomations.setSessionAutomation(input); } }',
    ),
  ).toBe(true);
  for (const text of [
    '// async setSessionAutomation(\nclass EventStore {}',
    'class Other { async setSessionAutomation() {} } class EventStore {}',
    'class EventStore { text = "async setSessionAutomation("; }',
    'class EventStore { abstract setSessionAutomation(): void; }',
  ])
    expect(hasFacadeAutomation(text)).toBe(false);
});

it('allows either compatibility layer to retire through the production guard', () => {
  // Keep the fixture and the guard's in-process Git calls outside hook overrides.
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('GIT_')) vi.stubEnv(name, undefined);
  }
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  const root = mkdtempSync(join(tmpdir(), 'store-retirement-'));
  roots.push(root);
  mkdirSync(join(root, 'packages/store/src'), { recursive: true });
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'packages/server/src'), { recursive: true });
  writeFileSync(join(root, 'packages/server/src/index.ts'), 'export {};');
  writeFileSync(
    join(root, 'packages/server/tsconfig.json'),
    JSON.stringify({
      compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext' },
      include: ['src/**/*.ts'],
    }),
  );
  writeFileSync(
    join(root, 'packages/store/tsconfig.json'),
    JSON.stringify({
      compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext' },
      include: ['src/**/*.ts'],
    }),
  );
  execFileSync('git', ['init', '-q', root]);
  writeFileSync(
    join(root, 'scripts/store-architecture-debt.json'),
    JSON.stringify({ methods: {}, imports: [] }),
  );
  const workspacePath = 'packages/store/src/google-workspace-compatibility.ts';
  const automationPath = 'packages/store/src/session-automation-compatibility.ts';
  const workspace = readFileSync(workspacePath, 'utf8');
  const automation = readFileSync(automationPath, 'utf8');
  const facade = (name: string, module: string) =>
    `import { ${name} } from './${module}.js'; class EventStore extends ${name} {}`;
  writeFileSync(join(root, workspacePath), workspace);
  writeFileSync(join(root, automationPath), automation);
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('SessionAutomationCompatibility', 'session-automation-compatibility'),
  );
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('SessionAutomationCompatibility', 'session-automation-compatibility').replace(
      '{}',
      '{ prepareSessionMove(input) { return this.sessionMoves.prepareSessionMove(input); } appendEvent(id, event) { return this.eventWrites.appendEvent(id, event); } listRunningTurns(id) { return this.turnRecords.listRunningTurns(id); } getProject(id) { return this.projectLifecycle.getProject(id); } getVeritySettings() { return this.veritySettings.getVeritySettings(); } getGoogleServiceCredentials(...args) { return this.googleConnections.getGoogleServiceCredentials(...args); } getBoundedHistory(...args) { return this.eventHistory.getBoundedHistory(...args); } }',
    ),
  );
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Architecture guard fixture',
      '-c',
      'user.email=architecture-test@example.com',
      'commit',
      '-qm',
      'test fixture baseline',
    ],
    { cwd: root },
  );
  vi.stubEnv(
    'STORE_ARCHITECTURE_BASE',
    execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  );
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('SessionAutomationCompatibility', 'session-automation-compatibility'),
  );
  expect(checkStoreArchitecture(root)).toEqual([]);
  writeFileSync(join(root, 'packages/store/src/store.ts'), 'class EventStore {}');
  expect(checkStoreArchitecture(root).length).toBeGreaterThan(0);
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('SessionAutomationCompatibility', 'session-automation-compatibility'),
  );
  for (const method of ['markSessionAutomation', 'getSessionWorkspaceFile']) {
    const shadow = facade(
      'SessionAutomationCompatibility',
      'session-automation-compatibility',
    ).replace(
      '{}',
      `{ ${method}(sessionId, marker) { return this.sessionAutomations.hasSessionAutomationMarker(sessionId, marker); } }`,
    );
    writeFileSync(join(root, 'packages/store/src/store.ts'), shadow);
    expect(checkStoreArchitecture(root)).toContain(
      'Facade shadows compatibility member: ' + method,
    );
  }
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('SessionAutomationCompatibility', 'session-automation-compatibility'),
  );
  const retiredMethod = automation.replace(/ {2}async getSessionAutomation\([\s\S]*?\n {2}}\n/, '');
  expect(retiredMethod).not.toBe(automation);
  writeFileSync(join(root, automationPath), retiredMethod);
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('SessionAutomationCompatibility', 'session-automation-compatibility').replace(
      '{}',
      '{ getSessionAutomation(id) { return this.sessionAutomations.deleteSessionAutomation(id); } }',
    ),
  );
  expect(checkStoreArchitecture(root)).toContain(
    'Facade shadows compatibility member: getSessionAutomation',
  );
  writeFileSync(join(root, automationPath), automation);
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('SessionAutomationCompatibility', 'session-automation-compatibility'),
  );
  writeFileSync(
    join(root, automationPath),
    "import { GoogleWorkspaceCompatibility } from './google-workspace-compatibility.js';",
  );
  expect(checkStoreArchitecture(root).length).toBeGreaterThan(0);
  writeFileSync(join(root, automationPath), automation);
  const settingsPath = 'packages/store/src/settings-compatibility.ts';
  const settings = readFileSync(settingsPath, 'utf8');
  writeFileSync(join(root, settingsPath), settings);
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('SettingsCompatibility', 'settings-compatibility'),
  );
  expect(checkStoreArchitecture(root)).toEqual([]);
  const connectionsPath = 'packages/store/src/google-connection-compatibility.ts';
  const connections = readFileSync(connectionsPath, 'utf8');
  writeFileSync(join(root, connectionsPath), connections);
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('GoogleConnectionCompatibility', 'google-connection-compatibility'),
  );
  expect(checkStoreArchitecture(root)).toEqual([]);
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('GoogleConnectionCompatibility', 'google-connection-compatibility').replace(
      '{}',
      '{ getSessionGmailConnection() { return this.googleConnections.getSessionCalendarConnection(); } }',
    ),
  );
  expect(checkStoreArchitecture(root)).toContain(
    'Facade shadows compatibility member: getSessionGmailConnection',
  );
  const projectPath = 'packages/store/src/project-compatibility.ts';
  const project = readFileSync(projectPath, 'utf8');
  writeFileSync(join(root, projectPath), project);
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('ProjectCompatibility', 'project-compatibility'),
  );
  expect(checkStoreArchitecture(root)).toEqual([]);
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('ProjectCompatibility', 'project-compatibility').replace(
      '{}',
      '{ getProject(id) { return this.projectLifecycle.deleteProject(id); } }',
    ),
  );
  expect(checkStoreArchitecture(root)).toContain('Facade shadows compatibility member: getProject');
  const eventDataPath = 'packages/store/src/event-data-compatibility.ts';
  writeFileSync(join(root, eventDataPath), readFileSync(eventDataPath, 'utf8'));
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('EventDataCompatibility', 'event-data-compatibility'),
  );
  expect(checkStoreArchitecture(root)).toEqual([]);
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('EventDataCompatibility', 'event-data-compatibility').replace(
      '{}',
      '{ getEvents(id) { return this.eventHistory.getEventsAfter(id, 0); } }',
    ),
  );
  expect(checkStoreArchitecture(root)).toContain('Facade shadows compatibility member: getEvents');
  const moveLayerPaths = ['session-turn', 'event-write', 'session-move'].map(
    (name) => `packages/store/src/${name}-compatibility.ts`,
  );
  for (const path of moveLayerPaths) writeFileSync(join(root, path), readFileSync(path, 'utf8'));
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('SessionMoveCompatibility', 'session-move-compatibility'),
  );
  expect(checkStoreArchitecture(root)).toEqual([]);
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('SessionMoveCompatibility', 'session-move-compatibility').replace(
      '{}',
      '{ getSessionMove(id, operation) { return this.sessionMoves.getSessionMove(operation, id); } }',
    ),
  );
  expect(checkStoreArchitecture(root)).toContain(
    'Facade shadows compatibility member: getSessionMove',
  );
  for (const path of moveLayerPaths) rmSync(join(root, path));
  rmSync(join(root, eventDataPath));
  rmSync(join(root, connectionsPath));
  writeFileSync(
    join(root, projectPath),
    project
      .replaceAll('GoogleConnectionCompatibility', 'SettingsCompatibility')
      .replace('./google-connection-compatibility.js', './settings-compatibility.js'),
  );
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('ProjectCompatibility', 'project-compatibility'),
  );
  expect(checkStoreArchitecture(root)).toEqual([]);
  rmSync(join(root, projectPath));
  writeFileSync(join(root, connectionsPath), connections);
  rmSync(join(root, settingsPath));
  writeFileSync(
    join(root, connectionsPath),
    connections
      .replaceAll('SettingsCompatibility', 'SessionAutomationCompatibility')
      .replace('./settings-compatibility.js', './session-automation-compatibility.js'),
  );
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('GoogleConnectionCompatibility', 'google-connection-compatibility'),
  );
  expect(checkStoreArchitecture(root)).toEqual([]);
  rmSync(join(root, connectionsPath));
  writeFileSync(join(root, settingsPath), settings);
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('SettingsCompatibility', 'settings-compatibility'),
  );

  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('SettingsCompatibility', 'settings-compatibility').replace(
      '{}',
      '{ getVeritySettings() { return this.veritySettings.getVeritySettingsRaw(); } }',
    ),
  );
  expect(checkStoreArchitecture(root)).toContain(
    'Facade shadows compatibility member: getVeritySettings',
  );
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('SessionAutomationCompatibility', 'session-automation-compatibility'),
  );
  expect(checkStoreArchitecture(root).length).toBeGreaterThan(0);
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('SettingsCompatibility', 'settings-compatibility'),
  );
  rmSync(join(root, automationPath));
  writeFileSync(
    join(root, settingsPath),
    settings
      .replaceAll('SessionAutomationCompatibility', 'GoogleWorkspaceCompatibility')
      .replace('./session-automation-compatibility.js', './google-workspace-compatibility.js'),
  );
  expect(checkStoreArchitecture(root)).toEqual([]);
  rmSync(join(root, workspacePath));
  writeFileSync(
    join(root, settingsPath),
    settings
      .replace(
        "import { SessionAutomationCompatibility } from './session-automation-compatibility.js';",
        '',
      )
      .replace(' extends SessionAutomationCompatibility', ''),
  );
  expect(checkStoreArchitecture(root)).toEqual([]);
  rmSync(join(root, settingsPath));
  writeFileSync(join(root, workspacePath), workspace);
  writeFileSync(join(root, automationPath), automation);
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('SessionAutomationCompatibility', 'session-automation-compatibility'),
  );
  // Automation retires first: only the workspace inheritance remains.
  rmSync(join(root, automationPath));
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('GoogleWorkspaceCompatibility', 'google-workspace-compatibility'),
  );
  expect(checkStoreArchitecture(root)).toEqual([]);
  // Workspace retires first: automation loses only its import and base.
  rmSync(join(root, workspacePath));
  const standalone = automation
    .replace(
      "import { GoogleWorkspaceCompatibility } from './google-workspace-compatibility.js';",
      '',
    )
    .replace(' extends GoogleWorkspaceCompatibility', '');
  writeFileSync(join(root, automationPath), standalone);
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    facade('SessionAutomationCompatibility', 'session-automation-compatibility'),
  );
  expect(checkStoreArchitecture(root)).toEqual([]);
  writeFileSync(
    join(root, automationPath),
    standalone.replace(
      'export abstract class SessionAutomationCompatibility {',
      'export abstract class SessionAutomationCompatibility { state = register();',
    ),
  );
  expect(checkStoreArchitecture(root).length).toBeGreaterThan(0);
  rmSync(join(root, automationPath));
  writeFileSync(join(root, 'packages/store/src/store.ts'), 'class EventStore {}');
  expect(checkStoreArchitecture(root)).toEqual([]);
  execFileSync('git', ['add', '-A'], { cwd: root });
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Architecture guard fixture',
      '-c',
      'user.email=architecture-test@example.com',
      'commit',
      '-qm',
      'retire compatibility layers',
    ],
    { cwd: root },
  );
  vi.stubEnv(
    'STORE_ARCHITECTURE_BASE',
    execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  );
  writeFileSync(
    join(root, 'packages/store/src/store.ts'),
    'class EventStore { markSessionAutomation(id, marker) { return this.sessionAutomations.hasSessionAutomationMarker(id, marker); } }',
  );
  expect(checkStoreArchitecture(root)).toContain(
    'Facade shadows compatibility member: markSessionAutomation',
  );
}, 60_000);

it('guards settings runtime members and permits type edits and retirement', () => {
  const current = readFileSync('packages/store/src/settings-compatibility.ts', 'utf8');
  expect(settingsCompatibilityProblems(current)).toEqual([]);
  expect(
    settingsCompatibilityProblems(
      "// import { SessionAutomationCompatibility } from './session-automation-compatibility.js';\n// extends SessionAutomationCompatibility\n" +
        current,
    ),
  ).toEqual([]);

  expect(
    settingsCompatibilityProblems(current.replace('projectId: string', 'projectId: string & {}')),
  ).toEqual([]);
  expect(settingsCompatibilityProblems('')).toEqual([]);
  for (const mutated of [
    current.replace(
      'return this.veritySettings.getVeritySettings();',
      'return this.veritySettings.getVeritySettingsRaw();',
    ),
    current.replace('extends SessionAutomationCompatibility', 'extends ForeignBase'),
    current.replace(
      "from './session-automation-compatibility.js';",
      "from './session-automation-compatibility.js' with { type: 'json' };",
    ),
    current.replace(
      'import { SessionAutomationCompatibility }',
      'import unrelated, { SessionAutomationCompatibility }',
    ),

    current.replace(
      "import { SessionAutomationCompatibility } from './session-automation-compatibility.js';",
      '',
    ),
    current.replace(
      'export abstract class SettingsCompatibility extends SessionAutomationCompatibility {',
      'export abstract class SettingsCompatibility extends SessionAutomationCompatibility { state = register();',
    ),
    current + '\nregister();',
  ])
    expect(settingsCompatibilityProblems(mutated).length).toBeGreaterThan(0);
  const standalone = current
    .replace(
      "import { SessionAutomationCompatibility } from './session-automation-compatibility.js';",
      '',
    )
    .replace(' extends SessionAutomationCompatibility', '');
  expect(settingsCompatibilityProblems(standalone, current, null)).toEqual([]);
  const workspace = current
    .replaceAll('SessionAutomationCompatibility', 'GoogleWorkspaceCompatibility')
    .replace('./session-automation-compatibility.js', './google-workspace-compatibility.js');
  expect(settingsCompatibilityProblems(workspace, current, 'GoogleWorkspaceCompatibility')).toEqual(
    [],
  );
  expect(
    settingsCompatibilityProblems(current, '', 'SessionAutomationCompatibility').length,
  ).toBeGreaterThan(0);
});

it('guards Google connection bodies, imports and independent retirement edges', () => {
  const current = readFileSync('packages/store/src/google-connection-compatibility.ts', 'utf8');
  expect(googleConnectionCompatibilityProblems(current)).toEqual([]);
  expect(
    googleConnectionCompatibilityProblems('// extends SettingsCompatibility\n' + current),
  ).toEqual([]);
  for (const mutated of [
    current.replace(
      'return this.googleConnections.disableSessionGmail(sessionId);',
      'return this.googleConnections.disableSessionCalendar(sessionId);',
    ),
    current.replace('extends SettingsCompatibility', 'extends ForeignBase'),
    current.replace(
      "from './settings-compatibility.js';",
      "from './settings-compatibility.js' with { type: 'json' };",
    ),
    current.replace(
      'import { SettingsCompatibility }',
      'import unrelated, { SettingsCompatibility }',
    ),
    current + '\nregister();',
  ])
    expect(googleConnectionCompatibilityProblems(mutated).length).toBeGreaterThan(0);
  for (const [parent, module] of [
    ['SessionAutomationCompatibility', 'session-automation-compatibility'],
    ['GoogleWorkspaceCompatibility', 'google-workspace-compatibility'],
  ] as const) {
    const retired = current
      .replaceAll('SettingsCompatibility', parent)
      .replace('./settings-compatibility.js', './' + module + '.js');
    expect(googleConnectionCompatibilityProblems(retired, current, parent)).toEqual([]);
  }
  const standalone = current
    .replace("import { SettingsCompatibility } from './settings-compatibility.js';", '')
    .replace(' extends SettingsCompatibility', '');
  expect(googleConnectionCompatibilityProblems(standalone, current, null)).toEqual([]);
  expect(googleConnectionCompatibilityProblems('')).toEqual([]);
  expect(googleConnectionCompatibilityProblems(current, '').length).toBeGreaterThan(0);
});

it('guards project bodies, imports and each parent retirement edge', () => {
  const current = readFileSync('packages/store/src/project-compatibility.ts', 'utf8');
  expect(projectCompatibilityProblems(current)).toEqual([]);
  for (const mutated of [
    current.replace(
      'return this.projectLifecycle.getProject(id);',
      'return this.projectLifecycle.deleteProject(id);',
    ),
    current.replace(
      'return this.projectRepositories.list(projectId, options);',
      'return this.projectRepositories.get(projectId, options);',
    ),
    current.replace('extends GoogleConnectionCompatibility', 'extends ForeignBase'),
    current.replace(
      "from './google-connection-compatibility.js';",
      "from './google-connection-compatibility.js' with { type: 'json' };",
    ),
    current.replace(
      'import { GoogleConnectionCompatibility }',
      'import unrelated, { GoogleConnectionCompatibility }',
    ),
    current + '\nregister();',
  ]) {
    expect(mutated).not.toBe(current);
    expect(projectCompatibilityProblems(mutated).length).toBeGreaterThan(0);
  }
  for (const [parent, module] of [
    ['SettingsCompatibility', 'settings-compatibility'],
    ['SessionAutomationCompatibility', 'session-automation-compatibility'],
    ['GoogleWorkspaceCompatibility', 'google-workspace-compatibility'],
  ] as const) {
    const retired = current
      .replaceAll('GoogleConnectionCompatibility', parent)
      .replace('./google-connection-compatibility.js', './' + module + '.js');
    expect(projectCompatibilityProblems(retired, current, parent)).toEqual([]);
  }
  const standalone = current
    .replace(
      "import { GoogleConnectionCompatibility } from './google-connection-compatibility.js';",
      '',
    )
    .replace(' extends GoogleConnectionCompatibility', '');
  expect(projectCompatibilityProblems(standalone, current, null)).toEqual([]);
  expect(projectCompatibilityProblems('')).toEqual([]);
  expect(projectCompatibilityProblems(current, '').length).toBeGreaterThan(0);
});

it('guards event data delegates and allows the project layer to retire', () => {
  const current = readFileSync('packages/store/src/event-data-compatibility.ts', 'utf8');
  expect(eventDataCompatibilityProblems(current)).toEqual([]);
  for (const mutated of [
    current.replace(
      'this.eventHistory.getEvents(sessionId)',
      'this.eventHistory.getEventsAfter(sessionId, 0)',
    ),
    current.replace('extends ProjectCompatibility', 'extends ForeignBase'),
    current.replace(
      'import { ProjectCompatibility }',
      'import unrelated, { ProjectCompatibility }',
    ),
  ]) {
    expect(mutated).not.toBe(current);
    expect(eventDataCompatibilityProblems(mutated)).not.toEqual([]);
  }
  const retired = current
    .replaceAll('ProjectCompatibility', 'GoogleConnectionCompatibility')
    .replace('./project-compatibility.js', './google-connection-compatibility.js');
  expect(eventDataCompatibilityProblems(retired, current, 'GoogleConnectionCompatibility')).toEqual(
    [],
  );
  expect(eventDataCompatibilityProblems(current, '')).not.toEqual([]);
});

it('guards session turn delegates and the event data retirement edge', () => {
  const current = readFileSync('packages/store/src/session-turn-compatibility.ts', 'utf8');
  expect(sessionTurnCompatibilityProblems(current)).toEqual([]);
  for (const mutated of [
    current.replace(
      'this.turnRecords.deleteQueuedTurn(id)',
      'this.turnRecords.clearRunningTurn(id)',
    ),
    current.replace('extends EventDataCompatibility', 'extends ForeignBase'),
    current.replace(
      'import { EventDataCompatibility }',
      'import unrelated, { EventDataCompatibility }',
    ),
  ]) {
    expect(mutated).not.toBe(current);
    expect(sessionTurnCompatibilityProblems(mutated)).not.toEqual([]);
  }
  const retired = current
    .replaceAll('EventDataCompatibility', 'ProjectCompatibility')
    .replace('./event-data-compatibility.js', './project-compatibility.js');
  expect(sessionTurnCompatibilityProblems(retired, current, 'ProjectCompatibility')).toEqual([]);
  expect(sessionTurnCompatibilityProblems(current, '')).not.toEqual([]);
});

it('guards event write delegates and the session turn retirement edge', () => {
  const current = readFileSync('packages/store/src/event-write-compatibility.ts', 'utf8');
  expect(eventWriteCompatibilityProblems(current)).toEqual([]);
  for (const mutated of [
    current.replace(
      'this.eventWrites.appendEvent(sessionId, event)',
      'this.eventWrites.drainQueuedTurn(sessionId, sessionId, event)',
    ),
    current.replace('extends SessionTurnCompatibility', 'extends ForeignBase'),
    current.replace(
      'import { SessionTurnCompatibility }',
      'import unrelated, { SessionTurnCompatibility }',
    ),
  ]) {
    expect(mutated).not.toBe(current);
    expect(eventWriteCompatibilityProblems(mutated)).not.toEqual([]);
  }
  const retired = current
    .replaceAll('SessionTurnCompatibility', 'EventDataCompatibility')
    .replace('./session-turn-compatibility.js', './event-data-compatibility.js');
  expect(eventWriteCompatibilityProblems(retired, current, 'EventDataCompatibility')).toEqual([]);
  expect(eventWriteCompatibilityProblems(current, '')).not.toEqual([]);
});

it('guards session move delegates, callback dispatch and the event write retirement edge', () => {
  const current = readFileSync('packages/store/src/session-move-compatibility.ts', 'utf8');
  expect(sessionMoveCompatibilityProblems(current)).toEqual([]);
  for (const mutated of [
    current.replace(
      'this.sessionMoves.getSessionMove(sessionId, operationId)',
      'this.sessionMoves.getSessionMove(operationId, sessionId)',
    ),
    current.replace(
      'this.getSessionBackendStates(sessionId)',
      'super.getSessionBackendStates(sessionId)',
    ),
    current.replace('extends EventWriteCompatibility', 'extends ForeignBase'),
    current.replace(
      'import { EventWriteCompatibility }',
      'import unrelated, { EventWriteCompatibility }',
    ),
  ]) {
    expect(mutated).not.toBe(current);
    expect(sessionMoveCompatibilityProblems(mutated)).not.toEqual([]);
  }
  const retired = current
    .replaceAll('EventWriteCompatibility', 'SessionTurnCompatibility')
    .replace('./event-write-compatibility.js', './session-turn-compatibility.js');
  expect(sessionMoveCompatibilityProblems(retired, current, 'SessionTurnCompatibility')).toEqual(
    [],
  );
  expect(sessionMoveCompatibilityProblems(current, '')).not.toEqual([]);
});

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { serverImportViolations } from './server-import-guard.mjs';

const FACADE = 'packages/store/src/store.ts';
const DEBT = 'scripts/store-architecture-debt.json';
const WORKSPACE_COMPATIBILITY = 'packages/store/src/google-workspace-compatibility.ts';

/** Only direct collaborator calls with forwarded parameters belong in facade methods.
 * Callback adapters and lifecycle infrastructure remain explicit migration debt.
 * @param {string} text */
export function facadeImplementations(text) {
  const source = ts.createSourceFile(FACADE, text, ts.ScriptTarget.Latest, true);
  const facade = source.statements.find(
    (node) => ts.isClassDeclaration(node) && node.name?.text === 'EventStore',
  );
  if (!facade || !ts.isClassDeclaration(facade)) throw new Error('EventStore class is missing');
  /** @type {Record<string, string>} */
  const debt = {};
  const compatibilityImport = source.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      statement.moduleSpecifier.text === './google-workspace-compatibility.js' &&
      !statement.importClause?.isTypeOnly &&
      statement.importClause?.namedBindings &&
      ts.isNamedImports(statement.importClause.namedBindings) &&
      statement.importClause.namedBindings.elements.some(
        (element) =>
          !element.isTypeOnly &&
          !element.propertyName &&
          element.name.text === 'GoogleWorkspaceCompatibility',
      ),
  );
  const extendsClauses =
    facade.heritageClauses?.filter((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword) ?? [];
  const compatibilityBase =
    compatibilityImport &&
    extendsClauses.length === 1 &&
    extendsClauses[0].types.length === 1 &&
    ts.isIdentifier(extendsClauses[0].types[0].expression) &&
    extendsClauses[0].types[0].expression.text === 'GoogleWorkspaceCompatibility' &&
    !extendsClauses[0].types[0].typeArguments?.length;
  const executableHeader =
    ts.getDecorators(facade)?.length || (extendsClauses.length > 0 && !compatibilityBase);
  const members = [
    ...(executableHeader ? [facade] : []),
    ...facade.members,
    ...source.statements.filter(
      (node) =>
        node !== facade &&
        !ts.isImportDeclaration(node) &&
        !ts.isExportDeclaration(node) &&
        !ts.isInterfaceDeclaration(node) &&
        !ts.isTypeAliasDeclaration(node),
    ),
  ];
  for (const member of members) {
    const body =
      ts.isFunctionLike(member) || ts.isClassStaticBlockDeclaration(member)
        ? 'body' in member
          ? member.body
          : undefined
        : undefined;
    const initializer = ts.isPropertyDeclaration(member) ? member.initializer : undefined;
    const decorators = ts.canHaveDecorators(member) ? ts.getDecorators(member) : undefined;
    const computedName = 'name' in member && member.name && ts.isComputedPropertyName(member.name);
    if (!body && !initializer && !decorators?.length && !computedName && member.parent === facade) {
      continue;
    }
    const name =
      ('name' in member && member.name ? member.name.getText(source) : undefined) ??
      (ts.isConstructorDeclaration(member)
        ? 'constructor'
        : ts.isVariableStatement(member)
          ? member.declarationList.declarations
              .map((declaration) => declaration.name.getText(source))
              .join(', ')
          : ts.SyntaxKind[member.kind]);
    const statements = body && ts.isBlock(body) ? body.statements : [];
    const expression =
      statements.length === 1 && ts.isReturnStatement(statements[0])
        ? statements[0].expression
        : undefined;
    const parameterNodes = ts.isFunctionLike(member) ? member.parameters : [];
    const forwarded =
      ts.isMethodDeclaration(member) &&
      !member.asteriskToken &&
      ts.isIdentifier(member.name) &&
      !decorators?.length &&
      parameterNodes.every(
        (parameter) =>
          !parameter.initializer &&
          ts.isIdentifier(parameter.name) &&
          !parameter.modifiers?.some(ts.isDecorator),
      ) &&
      expression &&
      ts.isCallExpression(expression) &&
      !ts.isOptionalChain(expression) &&
      ts.isPropertyAccessExpression(expression.expression) &&
      ts.isPropertyAccessExpression(expression.expression.expression) &&
      expression.expression.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
      expression.expression.expression.name.text !== 'db' &&
      expression.expression.expression.name.text !== 'rootDb' &&
      expression.arguments.length === parameterNodes.length &&
      expression.arguments.every((argument, index) => {
        const parameter = parameterNodes[index];
        if (!parameter || Boolean(parameter.dotDotDotToken) !== ts.isSpreadElement(argument)) {
          return false;
        }
        const value = ts.isSpreadElement(argument) ? argument.expression : argument;
        return ts.isIdentifier(value) && value.text === parameter.name.getText(source);
      });
    if (
      forwarded ||
      (member.parent === facade &&
        !decorators?.length &&
        !computedName &&
        isStoreWiring(initializer))
    ) {
      continue;
    }
    const key = member.parent === facade ? name : 'module: ' + name;
    if (Object.hasOwn(debt, key)) throw new Error('Duplicate facade exception: ' + key);
    // Print the parsed node so line breaks that change the syntax also change the hash.
    // The approved compatibility base has no constructor work. Ignore only its
    // required, argument-free super call when comparing the legacy constructor.
    let fingerprintMember = member;
    if (compatibilityBase && ts.isConstructorDeclaration(member) && member.body) {
      const first = member.body.statements[0];
      if (
        first &&
        ts.isExpressionStatement(first) &&
        ts.isCallExpression(first.expression) &&
        first.expression.expression.kind === ts.SyntaxKind.SuperKeyword &&
        first.expression.arguments.length === 0
      ) {
        fingerprintMember = ts.factory.updateConstructorDeclaration(
          member,
          member.modifiers,
          member.parameters,
          ts.factory.updateBlock(member.body, member.body.statements.slice(1)),
        );
      }
    }
    const syntax = ts
      .createPrinter({ removeComments: true })
      .printNode(ts.EmitHint.Unspecified, fingerprintMember, source);
    Object.defineProperty(debt, key, {
      enumerable: true,
      value: createHash('sha256').update(syntax).digest('hex').match(/.{8}/g)?.join(' ') ?? '',
    });
  }
  return debt;
}

/** @param {ts.Expression | undefined} initializer */
function isStoreWiring(initializer) {
  return (
    initializer &&
    ts.isNewExpression(initializer) &&
    ts.isIdentifier(initializer.expression) &&
    initializer.expression.text.endsWith('Store') &&
    (initializer.arguments ?? []).every((argument, index) => {
      if (initializer.expression.text === 'ProjectLifecycleStore' && index === 2) {
        return (
          ts.isPropertyAccessExpression(argument) &&
          argument.expression.kind === ts.SyntaxKind.ThisKeyword &&
          argument.name.text === 'projectChanges'
        );
      }
      if (!ts.isArrowFunction(argument)) return false;
      if (initializer.expression.text === 'AttachmentStore') {
        if (index === 1) return isForwardingCallback(argument, 'putAttachment', 2);
        if (index === 2) return isForwardingCallback(argument, 'putTextBlob', 1);
      }
      if (initializer.expression.text === 'TurnRecordStore') {
        if (index === 1) return isForwardingCallback(argument, 'isSessionDeleting', 1);
        if (index === 2) return isForwardingCallback(argument, 'listRunningTurns', 0);
        if (index === 3) return isForwardingCallback(argument, 'promptInitiatorAt', 2);
      }
      if (initializer.expression.text === 'PreviewShareStore') {
        if (index === 1) return isForwardingCallback(argument, 'encryptSecret', 1);
        if (index === 2) return isForwardingCallback(argument, 'decryptSecret', 1);
        if (index === 3) return isForwardingCallback(argument, 'getPublicPreviewShare', 1);
      }
      if (initializer.expression.text === 'ProjectLifecycleStore') {
        if (index === 1) return isForwardingCallback(argument, 'getProject', 1);
        if (index === 3) return isForwardingCallback(argument, 'listProjects', 0);
        if (index === 4) return isForwardingCallback(argument, 'listProjectsByOwnerRepo', 3);
      }
      if (index === 1 && initializer.expression.text === 'ProjectRepositoryStore') {
        return isForwardingCallback(argument, 'getProject', 1);
      }
      if (index === 1 && initializer.expression.text === 'EventHistoryStore') {
        return isForwardingCallback(argument, 'getEventsBeforeSeq', 3);
      }
      if (index === 2 && initializer.expression.text === 'EventHistoryStore') {
        return isForwardingCallback(argument, 'getEventsAfter', 2);
      }
      if (initializer.expression.text === 'GoogleConnectionStore' && index >= 2) {
        const method = [
          'getSession',
          'getProjectGoogleConnection',
          'getSessionGmailConnection',
          'getSessionCalendarConnection',
          'getSessionContactsConnection',
        ][index - 2];
        return method !== undefined && isForwardingCallback(argument, method, index === 2 ? 1 : 2);
      }
      return (
        argument.parameters.length === 0 &&
        ts.isPropertyAccessExpression(argument.body) &&
        argument.body.expression.kind === ts.SyntaxKind.ThisKeyword &&
        (argument.body.name.text === 'db' ||
          ((initializer.expression.text === 'GoogleWorkspaceStore' ||
            initializer.expression.text === 'GoogleConnectionStore') &&
            argument.body.name.text === 'googleAccounts') ||
          ((initializer.expression.text === 'AttendeeStateStore' ||
            initializer.expression.text === 'NetworkShareStore') &&
            argument.body.name.text === 'cipher') ||
          (initializer.expression.text === 'ProjectTeamStore' &&
            ['cipher', 'projectChanges'].includes(argument.body.name.text)) ||
          (initializer.expression.text === 'PlanImplementationStore' &&
            ['cipher', 'eventWrites', 'messageProjection'].includes(argument.body.name.text)))
      );
    })
  );
}

/** @param {ts.ArrowFunction} callback @param {string} method @param {number} arity */
function isForwardingCallback(callback, method, arity) {
  const { body, parameters } = callback;
  return (
    parameters.length === arity &&
    ts.isCallExpression(body) &&
    !ts.isOptionalChain(body) &&
    ts.isPropertyAccessExpression(body.expression) &&
    body.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
    body.expression.name.text === method &&
    body.arguments.length === arity &&
    parameters.every((parameter, index) => {
      const argument = body.arguments[index];
      return (
        ts.isIdentifier(parameter.name) &&
        !parameter.initializer &&
        !parameter.dotDotDotToken &&
        argument &&
        ts.isIdentifier(argument) &&
        argument.text === parameter.name.text
      );
    })
  );
}

/** @param {Record<string, string>} actual @param {Record<string, string>} allowed */
export function compareImplementations(actual, allowed) {
  return [
    ...Object.keys(actual)
      .filter((name) => actual[name] !== allowed[name])
      .map((name) => 'Unapproved facade implementation: ' + name),
    ...Object.keys(allowed)
      .filter((name) => !Object.hasOwn(actual, name))
      .map((name) => 'Remove retired facade exception: ' + name),
  ];
}

/** @param {Record<string, string>} current @param {Record<string, string>} base */
export function compareBaseline(current, base) {
  return Object.keys(current)
    .filter((name) => current[name] !== base[name])
    .map((name) => 'Facade exception added or changed: ' + name);
}

// Approved executable members may be removed. Types and comments are erased before comparison.
const WORKSPACE_COMPATIBILITY_SURFACE = {
  class: '03f8104141733924fc350bfd504d2d7a666d512f3d3ef7dbb421a7198730bbe3',
  getSessionWorkspaceFile: '9e4a069cb02e4eea19daf7b2cb0c43750bcd5261d888f54ffd227e9c042f9618',
  getSessionSlideDeck: '5ae5aee7e9477ff3c24343bf2f5fcabcbf70ddcd0fd33fa3326a28d08a638a64',
  setSessionWorkspaceFile: 'b82dacbe61d7489bb07c5e4fc216eac3eef07c19daea426b24a67ff45e235b4e',
  setSessionSlideDeck: 'b14f63723c436237f3ebe4ec8a08536f42df4317db9011f2612215a368c3482b',
  clearSessionWorkspaceFile: 'c73b5aae4315bf8020f14f2ffe6cc71b39f23df6d7cb615824f0cc7622660248',
  clearSessionSlideDeck: 'fe8ff0d43b47c592d202fae90d6a8cfaea3ce9995f9fd48f09e73604aa93a0fc',
  updateSessionWorkspaceRevision:
    '94196feffd12c711e6620a2442f5cf5e297744c90924137323482668b91ee760',
  updateSessionSlideDeckRevision:
    'e3948a87cef5b6760ddf9766fb69103b18c1dd58dc3bfd64d908e9cf81f31271',
  listRecentGoogleWorkspaceFileIds:
    '0eb18b47eaeefd01125ccfeec13a11c794c07d3e564bbbcff16a27b6e3657044',
  listRecentGoogleSlideDeckFileIds:
    '48916a78c996a185638647cd65801cf89e9a9386c6e1df7a07c564422e4e69e7',
  createGoogleSlideImageCleanup: 'd175bec0b3d3d00bac83b4254f41ab977150c5b85ef238d54613e4f77517e1d2',
  setGoogleSlideImageCleanupPermission:
    'f9087998ffb90e21aeeb0243be64228fb7228254f348bee0f7b4a3ac445acd54',
  markGoogleSlideImageCleanupReady:
    'fc37f49a2dcb7315c6a284486d9c2b27c3cc75814c97e464c2a9da8f812ccfad',
  failGoogleSlideImageCleanup: '149fd35c98973c0f5bbd8fa4851e94f8b54242b2ae65bded23d98f6438559b27',
  completeGoogleSlideImageCleanup:
    'dc25f2b3f22acd02bce516d9738bbda1fbd9df1ea32a7a85851864aacc1098f6',
  listGoogleSlideImageCleanups: '9ef61c545da988ab34fd0bffcfeeed3e7548c2056ba54d7f32b055e0c5ca3899',
  claimGoogleSlideInvocation: '151a012f40154e3b29fc2b07af102336570e11c37671e0a4933af6493a605faf',
  completeGoogleSlideInvocation: 'e6f4566ff5fa3dedb5c91f090e304a7870eb857077d739b685f767502c950a65',
  claimGoogleWorkspaceInvocation:
    'c77590eb2bfd1a166126a2830b7e293e3b5900bfa95f564ee4052443e4c9e65e',
  getCompletedGoogleWorkspaceInvocation:
    'b80bdf35e1cc82658fcf3f187144693ed82e814549736a6b90274d5dac1a8f60',
  completeGoogleWorkspaceInvocation:
    'cb817a305006a0463ae47eb27ccd4dbf19b8097995ecf6dc4694f702b2e53c8b',
  pruneGoogleSlideInvocations: 'fd6316a91526caaead8d1f7562b95ecb67697596779550bf7701e74a309cabd7',
};

/** @param {string} text */
export function workspaceCompatibilitySurface(text) {
  if (!text.trim()) return {};
  const javascript = ts.transpileModule(text, {
    compilerOptions: {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      removeComments: true,
      verbatimModuleSyntax: true,
    },
  }).outputText;
  const source = ts.createSourceFile(
    WORKSPACE_COMPATIBILITY,
    javascript,
    ts.ScriptTarget.Latest,
    true,
  );
  const printer = ts.createPrinter({ removeComments: true });
  /** @type {Record<string, string>} */
  const surface = {};
  /** @param {string} name @param {import('typescript').Node} node */
  const record = (name, node) => {
    if (Object.hasOwn(surface, name)) throw new Error('Duplicate compatibility member: ' + name);
    Object.defineProperty(surface, name, {
      enumerable: true,
      value: createHash('sha256')
        .update(printer.printNode(ts.EmitHint.Unspecified, node, source))
        .digest('hex'),
    });
  };
  for (const [index, statement] of source.statements.entries()) {
    if (
      ts.isExportDeclaration(statement) &&
      !statement.moduleSpecifier &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause) &&
      statement.exportClause.elements.length === 0
    )
      continue;
    if (
      ts.isClassDeclaration(statement) &&
      statement.name?.text === 'GoogleWorkspaceCompatibility'
    ) {
      record(
        'class',
        ts.factory.updateClassDeclaration(
          statement,
          statement.modifiers,
          statement.name,
          statement.typeParameters,
          statement.heritageClauses,
          [],
        ),
      );
      for (const member of statement.members) {
        record(member.name?.getText(source) ?? ts.SyntaxKind[member.kind], member);
      }
    } else {
      record('module: ' + index, statement);
    }
  }
  return surface;
}

/** @param {string} text @param {string | undefined} baseText */
export function workspaceCompatibilityProblems(text, baseText = undefined) {
  const surface = workspaceCompatibilitySurface(text);
  const problems = compareBaseline(surface, WORKSPACE_COMPATIBILITY_SURFACE);
  if (baseText !== undefined)
    problems.push(...compareBaseline(surface, workspaceCompatibilitySurface(baseText)));
  return problems.map((problem) => 'Workspace compatibility: ' + problem);
}

/** @param {string} root @param {string[]} files */
export function storeImportViolations(root, files) {
  return serverImportViolations(root, files, {
    source: 'packages/store/src/',
    roots: [FACADE],
    entries: new Set(['index.ts', 'testing.ts']),
    reportEdges: true,
  });
}

/** @param {string} root */
export function checkStoreArchitecture(root) {
  const files = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: root, encoding: 'utf8' },
  )
    .split('\0')
    .filter(
      (f) => /\.[cm]?[jt]sx?$/.test(f) && !f.startsWith('vendor/') && existsSync(join(root, f)),
    );
  const record = parseRecord(readFileSync(join(root, DEBT), 'utf8'));
  const problems = compareImplementations(
    facadeImplementations(readFileSync(join(root, FACADE), 'utf8')),
    record.methods,
  );
  const base = baseRecord(root);
  problems.push(
    ...workspaceCompatibilityProblems(
      existsSync(join(root, WORKSPACE_COMPATIBILITY))
        ? readFileSync(join(root, WORKSPACE_COMPATIBILITY), 'utf8')
        : '',
      base?.workspaceCompatibility,
    ),
  );
  const imports = storeImportViolations(root, files);
  for (const path of imports)
    if (!record.imports.includes(path)) problems.push('Store back-import: ' + path);
  for (const path of record.imports)
    if (!imports.includes(path)) problems.push('Remove retired import exception: ' + path);
  if (base) {
    problems.push(...compareBaseline(record.methods, base.methods));
    for (const path of record.imports)
      if (!base.imports.includes(path)) problems.push('Import exception added: ' + path);
  }
  return problems;
}

/** @param {string} root */
function baseRecord(root) {
  const cwd = root;
  const options = { cwd, encoding: /** @type {const} */ ('utf8') };
  const explicitBase = process.env.STORE_ARCHITECTURE_BASE;
  let ref = explicitBase;
  if (!ref) {
    try {
      ref = execFileSync('git', ['merge-base', 'HEAD', 'origin/main'], {
        ...options,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      // Local checkouts and non-PR CI can still check the current tree.
      return undefined;
    }
  }
  if (!execFileSync('git', ['ls-tree', '--name-only', ref, DEBT], options).trim()) {
    return undefined;
  }
  const compatibilityExists = execFileSync(
    'git',
    ['ls-tree', '--name-only', ref, WORKSPACE_COMPATIBILITY],
    options,
  ).trim();
  const record = parseRecord(execFileSync('git', ['show', ref + ':' + DEBT], options));
  // Only the original extraction starts from facade debt. After retirement, an
  // absent module is an empty surface, so its methods cannot be reintroduced.
  const initialExtraction = [
    'getSessionSlideDeck',
    'setSessionSlideDeck',
    'updateSessionSlideDeckRevision',
    'claimGoogleWorkspaceInvocation',
    'completeGoogleWorkspaceInvocation',
  ].every((method) => Object.hasOwn(record.methods, method));
  return {
    ...record,
    workspaceCompatibility: compatibilityExists
      ? execFileSync('git', ['show', ref + ':' + WORKSPACE_COMPATIBILITY], options)
      : initialExtraction
        ? undefined
        : '',
  };
}

/** @param {string} text */
function parseRecord(text) {
  const record = /** @type {unknown} */ (JSON.parse(text));
  if (
    !record ||
    typeof record !== 'object' ||
    !('methods' in record) ||
    !record.methods ||
    typeof record.methods !== 'object' ||
    Array.isArray(record.methods) ||
    !Object.values(record.methods).every((value) => typeof value === 'string') ||
    !('imports' in record) ||
    !Array.isArray(record.imports) ||
    !record.imports.every((value) => typeof value === 'string')
  ) {
    throw new Error('Invalid Store architecture debt record');
  }
  return {
    methods: /** @type {Record<string, string>} */ (record.methods),
    imports: /** @type {string[]} */ (record.imports),
  };
}

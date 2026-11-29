import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { serverImportViolations } from './server-import-guard.mjs';
const FACADE = 'packages/store/src/store.ts';
const SESSION_MOVE_COMPATIBILITY = 'packages/store/src/session-move-compatibility.ts';
const EVENT_WRITE_COMPATIBILITY = 'packages/store/src/event-write-compatibility.ts';
const SESSION_TURN_COMPATIBILITY = 'packages/store/src/session-turn-compatibility.ts';
const EVENT_DATA_COMPATIBILITY = 'packages/store/src/event-data-compatibility.ts';
const PROJECT_COMPATIBILITY = 'packages/store/src/project-compatibility.ts';
const GOOGLE_CONNECTION_COMPATIBILITY = 'packages/store/src/google-connection-compatibility.ts';
const SETTINGS_COMPATIBILITY = 'packages/store/src/settings-compatibility.ts';
const DEBT = 'scripts/store-architecture-debt.json';
const AUTOMATION_COMPATIBILITY = 'packages/store/src/session-automation-compatibility.ts';
const WORKSPACE_COMPATIBILITY = 'packages/store/src/google-workspace-compatibility.ts';
/** Only direct collaborator calls with forwarded parameters belong in facade methods.
 * Callback adapters and lifecycle infrastructure remain explicit migration debt.
 * @param {string} text
 * @param {string | null} compatibilityName
 * @param {boolean} requireCompatibility */
export function facadeImplementations(
  text,
  compatibilityName = 'SessionAutomationCompatibility',
  requireCompatibility = false,
) {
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
      statement.moduleSpecifier.text ===
        (compatibilityName === 'SessionMoveCompatibility'
          ? './session-move-compatibility.js'
          : compatibilityName === 'EventWriteCompatibility'
            ? './event-write-compatibility.js'
            : compatibilityName === 'SessionTurnCompatibility'
              ? './session-turn-compatibility.js'
              : compatibilityName === 'EventDataCompatibility'
                ? './event-data-compatibility.js'
                : compatibilityName === 'ProjectCompatibility'
                  ? './project-compatibility.js'
                  : compatibilityName === 'GoogleConnectionCompatibility'
                    ? './google-connection-compatibility.js'
                    : compatibilityName === 'SettingsCompatibility'
                      ? './settings-compatibility.js'
                      : compatibilityName === 'GoogleWorkspaceCompatibility'
                        ? './google-workspace-compatibility.js'
                        : './session-automation-compatibility.js') &&
      !statement.importClause?.isTypeOnly &&
      statement.importClause?.namedBindings &&
      ts.isNamedImports(statement.importClause.namedBindings) &&
      statement.importClause.namedBindings.elements.some(
        (element) =>
          !element.isTypeOnly && !element.propertyName && element.name.text === compatibilityName,
      ),
  );
  const extendsClauses =
    facade.heritageClauses?.filter((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword) ?? [];
  const compatibilityBase =
    compatibilityImport &&
    extendsClauses.length === 1 &&
    extendsClauses[0].types.length === 1 &&
    ts.isIdentifier(extendsClauses[0].types[0].expression) &&
    extendsClauses[0].types[0].expression.text === compatibilityName &&
    !extendsClauses[0].types[0].typeArguments?.length;
  const executableHeader =
    ts.getDecorators(facade)?.length ||
    (extendsClauses.length > 0 && !compatibilityBase) ||
    (requireCompatibility && compatibilityName !== null && !compatibilityBase);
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
    const cleanupReceiver =
      name === 'finishSessionDeletionCleanup' &&
      expression &&
      ts.isCallExpression(expression) &&
      ts.isPropertyAccessExpression(expression.expression) &&
      expression.expression.name.text === name &&
      ts.isPropertyAccessExpression(expression.expression.expression) &&
      expression.expression.expression.name.text === 'sessionLifecycle';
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
      expression.arguments.length === parameterNodes.length + Number(cleanupReceiver) &&
      expression.arguments.every((argument, index) => {
        const parameter = parameterNodes[index];
        if (!parameter && cleanupReceiver) return argument.kind === ts.SyntaxKind.ThisKeyword;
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
    // These collaborators are protected so the compatibility class can delegate.
    // Keep their executable wiring pinned to the original private declarations.
    if (
      member.parent === facade &&
      (name === 'messageProjection' || name === 'eventWrites') &&
      (ts.isPropertyDeclaration(member) || ts.isGetAccessorDeclaration(member)) &&
      member.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ProtectedKeyword)
    ) {
      const modifiers = member.modifiers.map((modifier) =>
        modifier.kind === ts.SyntaxKind.ProtectedKeyword
          ? ts.factory.createModifier(ts.SyntaxKind.PrivateKeyword)
          : modifier,
      );
      if (ts.isPropertyDeclaration(member))
        fingerprintMember = ts.factory.updatePropertyDeclaration(
          member,
          modifiers,
          member.name,
          member.questionToken ?? member.exclamationToken,
          member.type,
          member.initializer,
        );
      if (ts.isGetAccessorDeclaration(member))
        fingerprintMember = ts.factory.updateGetAccessorDeclaration(
          member,
          modifiers,
          member.name,
          member.parameters,
          member.type,
          member.body,
        );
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
      if (initializer.expression.text === 'EgressDestinationStore' && index !== 1) {
        return (
          argument.parameters.length === 0 &&
          (index === 0
            ? ts.isPropertyAccessExpression(argument.body) &&
              argument.body.expression.kind === ts.SyntaxKind.ThisKeyword &&
              argument.body.name.text === 'rootDb'
            : index === 2 &&
              ts.isCallExpression(argument.body) &&
              !ts.isOptionalChain(argument.body) &&
              argument.body.arguments.length === 0 &&
              ts.isPropertyAccessExpression(argument.body.expression) &&
              argument.body.expression.name.text === 'readEgressDestinations' &&
              ts.isPropertyAccessExpression(argument.body.expression.expression) &&
              argument.body.expression.expression.name.text === 'veritySettings' &&
              argument.body.expression.expression.expression.kind === ts.SyntaxKind.ThisKeyword)
        );
      }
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

/** @param {string} text @param {string} className @param {boolean} workspaceRetired */
function workspaceCompatibilitySurface(
  text,
  className = 'GoogleWorkspaceCompatibility',
  workspaceRetired = false,
) {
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
    if (ts.isClassDeclaration(statement) && statement.name?.text === className) {
      record(
        'class',
        ts.factory.updateClassDeclaration(
          statement,
          statement.modifiers,
          statement.name,
          statement.typeParameters,
          workspaceRetired && !statement.heritageClauses?.length
            ? [
                ts.factory.createHeritageClause(ts.SyntaxKind.ExtendsKeyword, [
                  ts.factory.createExpressionWithTypeArguments(
                    ts.factory.createIdentifier('GoogleWorkspaceCompatibility'),
                    undefined,
                  ),
                ]),
              ]
            : statement.heritageClauses,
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

const AUTOMATION_COMPATIBILITY_SURFACE = {
  'module: 0': 'c3096c67ba16f1f11765da12dd576cefa3bc77ba110d58b9d8fc438157da61e8',
  class: 'd104692975af7e8a0ee2a79a4c3a5e44d2508c3613060861f1fb8307001f845b',
  markSessionAutomation: 'ba28c555d16e5b9e20d475cb73328097a2b7b9cd59f723b71b029645816ca64a',
  hasSessionAutomationMarker: '219a35759e0c41ba480cd2511048d33d7e46f6bfba8116bfc84bd50c4ec8658d',
  deleteSessionAutomationMarker: 'f1b03e57b1f31da45563174d7948f4ddb7c9bf68bca2ba518cf9f3afa8067ae9',
  setSessionAutomation: 'd9031e53dc2801f93118fad8af293b6f51e1f502e0be1f7d4ce96c3a11b19829',
  getSessionAutomation: '7b8f2cff38dde69e84c44e967fd7451621531be87835bff272994c2e512f5e63',
  setSessionAutomationStatus: '20f77a01e59014c6097da25218b85afc0b3cc4d2e0ec60ba0ae4773b8709ee73',
  deleteSessionAutomation: 'ee757f7aaba1ad2f218792669aa26f83787b14c67e900999e4219ce349b0c996',
  listSessionAutomationStatuses: '4f5c485402d0453afbfc01862f639cdd39495ab3d75cc21858c28595c35755e9',
  listDueSessionAutomations: 'dfd24d4177bef4ec445a21196c33a4f20d3f99fac576c94cea1e00a11355a1f2',
  nextSessionAutomationDueAt: 'f40599c3e097675d0e738f2431c2708b728efe786bbaab25507ec57d235c784a',
  claimSessionAutomationRun: 'bd82b6f6b92d34b91f38d87967835f88f6509b5ce40a530fca068d8d7947b0b9',
  recordSessionAutomationOutcome:
    '40fd344c70e832955b6617d89a818dba3fae1d85260941ed578179d605e97b0b',
};

/** @param {string} text @param {string | undefined} baseText @param {boolean} workspaceRetired */
export function automationCompatibilityProblems(
  text,
  baseText = undefined,
  workspaceRetired = false,
) {
  const surface = workspaceCompatibilitySurface(
    text,
    'SessionAutomationCompatibility',
    workspaceRetired,
  );
  const problems = compareBaseline(surface, AUTOMATION_COMPATIBILITY_SURFACE);
  if (baseText !== undefined)
    problems.push(
      ...compareBaseline(
        surface,
        workspaceCompatibilitySurface(baseText, 'SessionAutomationCompatibility', workspaceRetired),
      ),
    );
  if (
    !workspaceRetired &&
    surface.class &&
    surface['module: 0'] !== AUTOMATION_COMPATIBILITY_SURFACE['module: 0']
  ) {
    problems.push('Active workspace compatibility requires its runtime base import');
  }
  if (workspaceRetired && text.trim()) {
    const source = ts.createSourceFile(
      AUTOMATION_COMPATIBILITY,
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    if (
      source.statements.some(
        (statement) =>
          (ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly) ||
          (ts.isClassDeclaration(statement) && statement.heritageClauses?.length),
      )
    ) {
      problems.push('Retired workspace compatibility must have no runtime import or base');
    }
  }
  return problems.map((problem) => 'Automation compatibility: ' + problem);
}

const SESSION_MOVE_COMPATIBILITY_SURFACE = {
  class: '4b83638ebfd865ef4361be68a8faeaf0bcda11ef12a0a8cad7f62b0150f8e7d7',
  listPreparedSessionMoves: '0d6881db8fb0d99d0c9abdffb16c2be6cdc42f26da925998f110d6e91b4e214b',
  listMovePreviewRestarts: '117d94b2007d48895a779f94ba97be315a9554c677358632e34e423f3f6983da',
  setMovePreviewRestart: '7cc507fd2e56468255714ae2f4f179c03e4d0359d62ba8275019d59049e6a0c2',
  getSessionMove: 'af93611af6c3f895ffff91baa466b24ae7f083a023acd8d52acc568bf3ae55c0',
  getSessionMoveNotice: 'd3da29e53e13032670e28602be487ac352ea57f2fc07ec35028cd12c75409ca4',
  prepareSessionMove: '5d46eccef97858ea0aee637c131e48003aed43cc002bf0dca64aa3353639ae0c',
  commitSessionMove: '7d32bf8824fe1c64a7968e5d4aa19eaa1c597ec6aca881e6e142c947f3f06f16',
  replaceLocalSessionWorkspace: '35a4b92ecda839fb165781496d0f57ddf01bc1946b48ecce3878c9639ec9983e',
  setSessionProject: '6f37d6fd69fb800585f314e7d2963d4ad6062de8677db20eeb7d49a700b620cc',
};

const EVENT_WRITE_COMPATIBILITY_SURFACE = {
  class: '5951cf40e8043b9e0bfcbf48e7641db06633a7a215cdd45be6c217e1b9859738',
  scheduleMessageProjection: 'bf79ec0ddcb05134ac7af8baddb3ec8f015d28a6399c0afa674834bbf83a00ae',
  waitForMessageProjectionIdle: '2951eeb7a2176f92058b6a16d143bd82cade05f13ac85d91c257b62bc93bfd55',
  searchMessages: 'c7f6ace0b5b5745680798314c4a16faf7c586bb1d023d4bfa2e67b1dbb79bb9a',
  reserveBackgroundDispatch: 'bc9df3e518cb3b52f6ae4600541e31e3762995b60a3f0241171ee78f018b6b85',
  admitBackgroundDispatch: '436b215393857a58411cf63610e4e3983a225665c9893adbf76de00cee0e717b',
  appendEvent: 'dbff683f8dd77dd1b7189d769ca2e3222aa2a46438a286f4c5b245c2d9cc2dad',
  appendEventForRunningTurn: '2a7b9a52e05825c6882112df7db47122d3c969ddc687e9ac07ed35db81886c0d',
  ingestRunnerFrame: '9acb3ef7f2fed36394d4d76935e4764f671acd42a5e7cfc5c2491f70241ec1a0',
  hasAbandonedRunnerTurns: '7f572ce4d5f2d7d8281accfc3b01510732e3558f522f5092a558f53d0ed0f95c',
  fenceAbandonedTurn: '4f75083a6f7f0689c765f75ebb54a31f67fa734ce83191f9fca5fd8e5b8e17a8',
  fenceRunningTurnIfSilent: 'a2c5145910fdf2cf6ab68068d2621eea99e93137723e2466ac78c664f2d53999',
  releaseRunningTurnFence: '06a3145cb030dfa7d3c25702cef76a1a264ed593dd1547e058f50399ba44e98b',
  drainQueuedTurn: '9987901c44aa5ce286ded84c508daf21d9a49077b6411fa334fb37a9985ab07f',
};

const SESSION_TURN_COMPATIBILITY_SURFACE = {
  class: '9ef5adfa14b4bba857d9a52f7cd7feb9181c3b032ef09f5484085ea8ae228d60',
  runningTurnInitiator: '46db5dd8c077cfd40f4350b3eab5d0ef3feba3b6ad978cf8708bd462edd18140',
  listSessionProjectionFacts: '9bd9194efab85eacde6ec14429af5beb3639ea049fc3bf8612283b266f2da9de',
  listSessionProjectionEvents: '46a3c08e8057d2b461dbf432875198a56909285aa25c92bdd168d66d6f95bff2',
  visitSessionProjectionEvents: '54de152cdb4da50a6ac5b28e5f8ea28acfcb01cd812ee60d0fcae80e7fcc731d',
  listRecentSessionProjectionEvents:
    'd47ef2d613686c5294b3c2f4d992428119d75f3bad2dd22a1dd399fb1b746141',
  latestSessionTurnControlEvent: '8d81a1714205516ff531a5748c7d5fd986e744f06d4cc0a05b87a251c57bd849',
  sessionHasTaskLifecycleEvent: '12d73979e78f457f3b5202153e09ae29c9db3006389e33ed94be43c617729430',
  enqueueTurn: '0274e921af8d05a5dcf20577ec0e975f710087224c0dafb87f6ebdbcebb704a5',
  deleteQueuedTurn: '48cd749498cd439039accac0b320a98e4650267bf3fed78eb3f798ca6d6d9cd1',
  deleteQueuedTurns: 'ec482b1a65793ac1d0a044acf6bee34bf578a5f0f7c2724215e30803d7e6bf78',
  listQueuedTurns: 'a5593307d888136465a107982346a3df7b6e961668043a3969d8ee4985da6f45',
  markTurnRunning: 'bd7ab5bc749161e5451819c731893325d84155eb0ce7790ea0654817dd0f8240',
  confirmTurnSettled: '14fb56384dc911bec631e0ffceca8cf14b0e6d57920326e3afe314630215858f',
  bindTurnIdentity: 'e05cd641740eb626649c62506e665b1daf3e1efa21bb8649c473895ff2c5ec68',
  clearRunningTurn: '4345f004e15907b62d9d309ddc2fd8f443ffc244eb90af84a614d18f36f9042c',
  resolveRunnerTurnOwnership: 'd1cabb83c42fd970ca314e793cfb1f6d849bf08afe160ef309773ff2e2a3d1d5',
  listRunningTurns: '0817ad863a06333b4071dc1b0493922e1154348502a3504ec0e2620260981f23',
};

const EVENT_DATA_COMPATIBILITY_SURFACE = {
  class: '61a49361711cccf2145e8d19bc6eb04b382a1a68c8a638071a2813d40996a6b6',
  getSessionEventStats: '3a08515048707875e8ffdc88bb04828db27db96ccc2509ebbd19705c1cea6675',
  latestEventSeq: '7719a1c33dd2aae928a6648640666b926252bf9e71cda49fcf76aa368eca0b0f',
  putTextBlob: '5fd32dec5416425c930f165db32f61cb0a957761f6256c216036129c1555d4a3',
  putAttachment: '337b4bad7990f967ae30a770905d300344fe024df07eb5aa3bb0342c1d94b08d',
  getAttachment: '5bc3597bbf35a1aa48b2b3d2c2780390766291e88f6d3d4a2869ad0cb1ad4dc3',
  sessionHasAttachment: '0e24335e2e6b228edad9c8843a94d0ca89ea907084dbd0ef1ca45e65cc6dc5a9',
  getLatestDevServersEvent: '2023d2be292fe3fdddf913ec8bc1e077d469d7246d029639ea1c4ff3537b0c77',
  getMcpAppEvent: 'a786926a9f3a0ddc8fcabeed9e04a3d2879d4a030a90ed31ba1c6320ecc0c415',
  getEvents: '35e0846b3eeab3d32cfea3190825a659200511f4937d8ebc98f1939d9423494e',
  getBoundedHistory: '52923719e35318776310f4c2799a33ade411b0626e5c8e2cd76cb3e64d4ffd12',
  getEventsBeforeSeq: '46ddbd57eafadc62f8decf3134822f945dfc6c0f068cfe772383b8c3b54c3b9b',
  latestPromptInitiator: 'bbbad4dc1050f4526eab42c7dd6dec9eb993656c2dec58338e2c7c3ef1928886',
  promptInitiatorAt: '67c43815e978715cc5a650366257072e35e6dd7f1a7b71d51b5f9b0eed9a138f',
  getEventsAfter: '4b5f72f7858d85887665bab66484355398f2ba0bed191a64329561ab727a8c04',
};

const PROJECT_COMPATIBILITY_SURFACE = {
  class: '9621056d87c96ae94b68d61939769a45489a22f4d759282f9089aa61e5641996',
  listProjectRepositories: '631ea2ecc0084a815bd3b84ab53e1dc5dd626a72381990cc8522eafa20692c99',
  getProjectRepository: '90ab09e3257eab563a53844399a4d1e2251a05f7c50f84e0620f17e60cb5a597',
  addProjectRepository: 'c8e8ab2a52c34548cab87518dcb6e72bdfb521281195b55bf3b4ef737adee9f5',
  removeProjectRepository: '34a0e3688a752471ef80b6cf883c868cac6263f31725765a987e39fce50c883d',
  recordRepositoryPullRequest: 'e265e5b054f1ee27d236c4285aa5e9abcd4fa0b047fa6979ead35b56efaa180e',
  sessionRepositoryWorkspaceSessionId:
    '8ea62f257ed4c89e00b471db871259ccceb13321c1f6551136478c51eeba2185',
  listSessionRepositoryWorkspaces:
    '9b979e45b721592d5df00f1640872943f2633922309c4d0d25b6c2581a0e2f9f',
  upsertSessionRepositoryWorkspace:
    '0d45ea19e326cfbb1ddc444ddfb924920ae826f9efd88a3120696aec8de958ff',
  upsertProject: 'e5184407e4d2535b540cbca7dc7cf30aee021796239dbba854d6eeea8063d542',
  createRepositoryProject: '576a77ce07559a11df38d3c706b90433d250e3f203fccbf431697d6f120947dc',
  createProject: '31416e47e64595263a324f9d9982f7e38aa4b5e44c4f2e80e854cc71ae2f5308',
  renameProject: '7319081588c1b5b886e95c2c63d9a283c636c10cac4401413ffebdd78c4610a0',
  getProject: 'ec17e65b50abec4ef13ac5b4c071be9302ef1f73574e0b4ee1885e3879db5824',
  getProjectByOwnerRepo: 'a138e24affb8129425dcdb54b023bb1781c7437b5860cb2978569b4b073eacae',
  listProjectsByOwnerRepo: '47ba05e6a29dedc5b2bcbb5471a262bd1221f5c571662b0580341d61bb9e071c',
  linkProjectToGitHub: '58c2922602cf1004340a45a53893c7b9056ff9a8ec71b0a70c30b4b5eb10bd8f',
  disconnectProjectFromGitHub: '801f1a2c4e363672097ee6a9eb404faf5078b2ef2c93107e0c5a34b283a73fb8',
  reserveProjectIdentity: '675ee1b713d330602d869cdb73de3afa21bc37b55d8e76eb3ed67747481d8ddb',
  releaseProjectIdentity: 'b6166f40939128b6ceff875c9546fbf09cb741bd6d09aff89f89c9a532f94de5',
  listProjects: 'eb527df1121d61d4fd2ad71b893afcd39a37cd89b89505cbdba633f6021532be',
  reorderProjects: 'fd5270d6ab2aea2a44a8cd4b0fb1bc36689182b13c117f11b1c33654a82359fb',
  hideProject: 'f38daa012e78fcaf42296b14e4f372a3de958877cee38b0ab393dfd102b5fbd2',
  deleteProject: '093142495b7fe284a9b26ac45b921e8b293a793e32feb946f0cdfdb5e4c3bb9e',
  updateProjectState: '997839d9a210340ef6790998c8562ff2830eb971f3be58ced15df3a5a128dea8',
  updateProjectSleepState: '2966a7b8d7a0b4285ead9ba5e534c90b41d089abbc9c9378b03ab919174e21d9',
  recordProjectImageRef: '8d2138cc7e6732c4012ffc0bac128039e5b61eb82bc73f398160ebbc808cec57',
  setProjectSetupStatus: '3b7a9abe1a0a7570d67325d3f5493162121ef03526de3e2459f7a208c9ac37ab',
  updateProjectReleaseStatus: '6c03dd0ab37add8ef75b6c4842508d870fd271fd447c6c307d437dc73c986af3',
};

const SETTINGS_COMPATIBILITY_SURFACE = {
  class: 'fafbd452481b6534c04baf5bd0c26a6e5c5316d0d6d9fc2998ddf8ea49d3ffb9',
  getVeritySettings: '47f6e89593c631e4e64a5580df2032596f97b605a404f6f8b35dccaa03a8364f',
  getVeritySettingsRaw: '28e34239d950b58896c2438656778e254868387a3e915cfdf8479cee70c01e0a',
  updateVeritySettings: '16376231668f963f8228b2638468c33d2eab275b4306fd7a6567436639b86b00',
  updateTranscribeBackendMode: '27924805c74affa8c0c791712e1c96eafa48d05688f30afcc5ce55dfdbb27766',
  getProjectSettings: '99466a57fde4bfd29dee21b6f6aaa01b087c4485545fa15539248b285530ee59',
  getProjectSettingsRaw: '2f84f8b763fd9c3488a2c8129b298d5d4741d4c39273fe3e04118f05a9382bf7',
  updateProjectSettings: '65d597e2a64315d45e876a9895454a00bb7f4cf3f7a23efb3ee081bd3d4cb390',
  appendProjectMemory: '0f0588f47672836010d9fdfc205714aba718397adeef7a2c05b81eb2f581b23e',
};

const GOOGLE_CONNECTION_COMPATIBILITY_SURFACE = {
  class: '86ab7ecacbd27d042eeffcf934263fdff7613759eb55c43e553b4bd039bd222d',
  getGoogleServiceCredentials:
    // This executable AST fingerprint guards the credential lookup delegation.
    'c875a09879319d63bbecdeca7fca075dfca253aa39ef2c414b817b71e6c11789',
  countLegacyProjectGoogleSessions:
    '22cfac5a50b9e45239ba00907aeec5e554038e2f0f44a53846847fffb00a5e68',
  getProjectGoogleConnection: 'ce93a9ba6dbc3fda453f91597316034433f88ff70b399fca015889b65d0907cc',
  enableProjectGoogleConnection: 'da05d7997b02350e6afed3859a4d851d15d400cdfc2f1114683e26c9ce43c6d2',
  disableProjectGoogleConnection:
    '953d0a7bad449195b2e07ce295169f0b8e103465aa73f3598f6b286323dcc030',
  getSessionGmailConnection: '8e77ddc9d4445523a59aaecff7f24095796d74a9e7df7f566ec377ac4cb89f38',
  enableSessionGmail: 'bda44d6f8a959ed83dce1bf004ca003509ad74f345df96c58acc7138559ac480',
  disableSessionGmail: 'e36de67438f24f98d01240c4bb8ad7f27350df5621e29eb4df400ce2ef7ea8ca',
  clearSessionGmailConnections: '97b94c59061a40ba73a207e8a3fc96d9d0511f759b427226c22f663ae3ddfc59',
  getSessionCalendarConnection: 'a29f12b59ca59277a3c239adae55525426cc54f607ee638461aa9db8b2995eb4',
  enableSessionCalendar: '2445c920ffb9e439c129a4355852a047651e5845114da80f930c446018c995a3',
  disableSessionCalendar: '1cc4201a8a749384b5b6dc08e96135aaa2dfaa8f6c38e4ce995e4c498048eb3c',
  clearSessionCalendarConnections:
    '5e9a6889713f1759ddaacb7a138ab93f4648370ac015e350a16aeef82040d381',
  getSessionContactsConnection: 'ce18ca4c15ebe78fcc580ec20fb32c6d2913e50ead0e79e1001a0b2a2c35b93b',
  enableSessionContacts: 'df255e5038f4d1176cae8cbc0482ae3a20afc1cabdbdd9e877c06467d3f8e68d',
  disableSessionContacts: '38e087723b92d69959ebd006c350eadf964a6ce80fe2244de69ae2b059147ed3',
  clearSessionContactsConnections:
    'bdf2e03bd67133f9e3ec13c9539fc4290fd58d5863d966a65982b2e0ac97b809',
};

/** @param {string} text @param {string | undefined} baseText @param {string | null} parent */
export function sessionMoveCompatibilityProblems(
  text,
  baseText = undefined,
  parent = 'EventWriteCompatibility',
) {
  return compatibilityLayerProblems(
    text,
    baseText,
    parent,
    SESSION_MOVE_COMPATIBILITY,
    'SessionMoveCompatibility',
    SESSION_MOVE_COMPATIBILITY_SURFACE,
    {
      EventWriteCompatibility: './event-write-compatibility.js',
      SessionTurnCompatibility: './session-turn-compatibility.js',
      EventDataCompatibility: './event-data-compatibility.js',
      ProjectCompatibility: './project-compatibility.js',
      GoogleConnectionCompatibility: './google-connection-compatibility.js',
      SettingsCompatibility: './settings-compatibility.js',
      SessionAutomationCompatibility: './session-automation-compatibility.js',
      GoogleWorkspaceCompatibility: './google-workspace-compatibility.js',
    },
  ).map((problem) => 'Session move compatibility: ' + problem);
}

/** @param {string} text @param {string | undefined} baseText @param {string | null} parent */
export function eventWriteCompatibilityProblems(
  text,
  baseText = undefined,
  parent = 'SessionTurnCompatibility',
) {
  return compatibilityLayerProblems(
    text,
    baseText,
    parent,
    EVENT_WRITE_COMPATIBILITY,
    'EventWriteCompatibility',
    EVENT_WRITE_COMPATIBILITY_SURFACE,
    {
      SessionTurnCompatibility: './session-turn-compatibility.js',
      EventDataCompatibility: './event-data-compatibility.js',
      ProjectCompatibility: './project-compatibility.js',
      GoogleConnectionCompatibility: './google-connection-compatibility.js',
      SettingsCompatibility: './settings-compatibility.js',
      SessionAutomationCompatibility: './session-automation-compatibility.js',
      GoogleWorkspaceCompatibility: './google-workspace-compatibility.js',
    },
  ).map((problem) => 'Event write compatibility: ' + problem);
}

/** @param {string} text @param {string | undefined} baseText @param {string | null} parent */
export function sessionTurnCompatibilityProblems(
  text,
  baseText = undefined,
  parent = 'EventDataCompatibility',
) {
  return compatibilityLayerProblems(
    text,
    baseText,
    parent,
    SESSION_TURN_COMPATIBILITY,
    'SessionTurnCompatibility',
    SESSION_TURN_COMPATIBILITY_SURFACE,
    {
      EventDataCompatibility: './event-data-compatibility.js',
      ProjectCompatibility: './project-compatibility.js',
      GoogleConnectionCompatibility: './google-connection-compatibility.js',
      SettingsCompatibility: './settings-compatibility.js',
      SessionAutomationCompatibility: './session-automation-compatibility.js',
      GoogleWorkspaceCompatibility: './google-workspace-compatibility.js',
    },
  ).map((problem) => 'Session turn compatibility: ' + problem);
}

/** @param {string} text @param {string | undefined} baseText @param {string | null} parent */
export function eventDataCompatibilityProblems(
  text,
  baseText = undefined,
  parent = 'ProjectCompatibility',
) {
  return compatibilityLayerProblems(
    text,
    baseText,
    parent,
    EVENT_DATA_COMPATIBILITY,
    'EventDataCompatibility',
    EVENT_DATA_COMPATIBILITY_SURFACE,
    {
      ProjectCompatibility: './project-compatibility.js',
      GoogleConnectionCompatibility: './google-connection-compatibility.js',
      SettingsCompatibility: './settings-compatibility.js',
      SessionAutomationCompatibility: './session-automation-compatibility.js',
      GoogleWorkspaceCompatibility: './google-workspace-compatibility.js',
    },
  ).map((problem) => 'Event data compatibility: ' + problem);
}

/** @param {string} text @param {string | undefined} baseText @param {string | null} parent */
export function projectCompatibilityProblems(
  text,
  baseText = undefined,
  parent = 'GoogleConnectionCompatibility',
) {
  return compatibilityLayerProblems(
    text,
    baseText,
    parent,
    PROJECT_COMPATIBILITY,
    'ProjectCompatibility',
    PROJECT_COMPATIBILITY_SURFACE,
    {
      GoogleConnectionCompatibility: './google-connection-compatibility.js',
      SettingsCompatibility: './settings-compatibility.js',
      SessionAutomationCompatibility: './session-automation-compatibility.js',
      GoogleWorkspaceCompatibility: './google-workspace-compatibility.js',
    },
  ).map((problem) => 'Project compatibility: ' + problem);
}

/** @param {string} text @param {string | undefined} baseText @param {string | null} parent */
export function settingsCompatibilityProblems(
  text,
  baseText = undefined,
  parent = 'SessionAutomationCompatibility',
) {
  return compatibilityLayerProblems(
    text,
    baseText,
    parent,
    SETTINGS_COMPATIBILITY,
    'SettingsCompatibility',
    SETTINGS_COMPATIBILITY_SURFACE,
    {
      SessionAutomationCompatibility: './session-automation-compatibility.js',
      GoogleWorkspaceCompatibility: './google-workspace-compatibility.js',
    },
  ).map((problem) => 'Settings compatibility: ' + problem);
}

/** @param {string} text @param {string | undefined} baseText @param {string | null} parent */
export function googleConnectionCompatibilityProblems(
  text,
  baseText = undefined,
  parent = 'SettingsCompatibility',
) {
  return compatibilityLayerProblems(
    text,
    baseText,
    parent,
    GOOGLE_CONNECTION_COMPATIBILITY,
    'GoogleConnectionCompatibility',
    GOOGLE_CONNECTION_COMPATIBILITY_SURFACE,
    {
      SettingsCompatibility: './settings-compatibility.js',
      SessionAutomationCompatibility: './session-automation-compatibility.js',
      GoogleWorkspaceCompatibility: './google-workspace-compatibility.js',
    },
  ).map((problem) => 'Google connection compatibility: ' + problem);
}

/**
 * @param {string} text
 * @param {string | undefined} baseText
 * @param {string | null} parent
 * @param {string} file
 * @param {string} className
 * @param {Record<string, string>} baseline
 * @param {Record<string, string>} parents
 */
function compatibilityLayerProblems(text, baseText, parent, file, className, baseline, parents) {
  // Normalize only the permitted retirement edge; runtime members remain fingerprinted.
  const normalize = (/** @type {string} */ value) => {
    const source = ts.createSourceFile(file, value, ts.ScriptTarget.Latest, true);
    const statements = source.statements.flatMap((statement) => {
      if (
        ts.isImportDeclaration(statement) &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        Object.values(parents).includes(statement.moduleSpecifier.text)
      )
        return [];
      if (ts.isClassDeclaration(statement) && statement.name?.text === className) {
        return [
          ts.factory.updateClassDeclaration(
            statement,
            statement.modifiers,
            statement.name,
            statement.typeParameters,
            statement.heritageClauses?.filter(
              (clause) =>
                !(
                  clause.token === ts.SyntaxKind.ExtendsKeyword &&
                  clause.types.length === 1 &&
                  clause.types[0] !== undefined &&
                  ts.isIdentifier(clause.types[0].expression) &&
                  Object.keys(parents).includes(clause.types[0].expression.text)
                ),
            ),
            statement.members,
          ),
        ];
      }
      return [statement];
    });
    return ts
      .createPrinter({ removeComments: true })
      .printFile(ts.factory.updateSourceFile(source, statements));
  };
  const surface = workspaceCompatibilitySurface(normalize(text), className);
  const problems = compareBaseline(surface, baseline);
  if (baseText !== undefined)
    problems.push(
      ...compareBaseline(surface, workspaceCompatibilitySurface(normalize(baseText), className)),
    );
  if (surface.class) {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const cls = source.statements.find(
      (n) => ts.isClassDeclaration(n) && n.name?.text === className,
    );
    const bases =
      cls && ts.isClassDeclaration(cls)
        ? (cls.heritageClauses
            ?.filter((c) => c.token === ts.SyntaxKind.ExtendsKeyword)
            .flatMap((c) => c.types) ?? [])
        : [];
    const module = parent === null ? undefined : parents[parent];
    const imports = source.statements
      .filter(ts.isImportDeclaration)
      .filter((n) => !n.importClause?.isTypeOnly);
    const imported = imports[0];
    const bindings = imported?.importClause?.namedBindings;
    const element = bindings && ts.isNamedImports(bindings) ? bindings.elements[0] : undefined;
    const validImport =
      imports.length === 1 &&
      imported &&
      !imported.attributes &&
      !imported.importClause?.name &&
      ts.isStringLiteral(imported.moduleSpecifier) &&
      imported.moduleSpecifier.text === module &&
      bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.length === 1 &&
      element &&
      element.name.text === parent &&
      !element.propertyName &&
      !element.isTypeOnly;
    const base = bases[0];
    if (
      parent
        ? bases.length !== 1 ||
          !base ||
          base.expression.getText(source) !== parent ||
          base.typeArguments?.length ||
          !validImport
        : bases.length || imports.length
    )
      problems.push('Invalid compatibility base or runtime import');
  }
  return problems;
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
  const workspace = existsSync(join(root, WORKSPACE_COMPATIBILITY))
    ? readFileSync(join(root, WORKSPACE_COMPATIBILITY), 'utf8')
    : '';
  const automation = existsSync(join(root, AUTOMATION_COMPATIBILITY))
    ? readFileSync(join(root, AUTOMATION_COMPATIBILITY), 'utf8')
    : '';
  const settings = existsSync(join(root, SETTINGS_COMPATIBILITY))
    ? readFileSync(join(root, SETTINGS_COMPATIBILITY), 'utf8')
    : '';
  const connections = existsSync(join(root, GOOGLE_CONNECTION_COMPATIBILITY))
    ? readFileSync(join(root, GOOGLE_CONNECTION_COMPATIBILITY), 'utf8')
    : '';
  const project = existsSync(join(root, PROJECT_COMPATIBILITY))
    ? readFileSync(join(root, PROJECT_COMPATIBILITY), 'utf8')
    : '';
  const eventData = existsSync(join(root, EVENT_DATA_COMPATIBILITY))
    ? readFileSync(join(root, EVENT_DATA_COMPATIBILITY), 'utf8')
    : '';
  const sessionTurn = existsSync(join(root, SESSION_TURN_COMPATIBILITY))
    ? readFileSync(join(root, SESSION_TURN_COMPATIBILITY), 'utf8')
    : '';
  const eventWrite = existsSync(join(root, EVENT_WRITE_COMPATIBILITY))
    ? readFileSync(join(root, EVENT_WRITE_COMPATIBILITY), 'utf8')
    : '';
  const sessionMove = existsSync(join(root, SESSION_MOVE_COMPATIBILITY))
    ? readFileSync(join(root, SESSION_MOVE_COMPATIBILITY), 'utf8')
    : '';
  const sessionMoveActive = !!workspaceCompatibilitySurface(sessionMove, 'SessionMoveCompatibility')
    .class;
  const eventWriteActive = !!workspaceCompatibilitySurface(eventWrite, 'EventWriteCompatibility')
    .class;
  const sessionTurnActive = !!workspaceCompatibilitySurface(sessionTurn, 'SessionTurnCompatibility')
    .class;
  const eventDataActive = !!workspaceCompatibilitySurface(eventData, 'EventDataCompatibility')
    .class;
  const projectActive = !!workspaceCompatibilitySurface(project, 'ProjectCompatibility').class;
  const connectionsActive = !!workspaceCompatibilitySurface(
    connections,
    'GoogleConnectionCompatibility',
  ).class;
  const settingsActive = !!workspaceCompatibilitySurface(settings, 'SettingsCompatibility').class;
  const workspaceActive = !!workspaceCompatibilitySurface(workspace).class;
  const automationActive = !!workspaceCompatibilitySurface(
    automation,
    'SessionAutomationCompatibility',
  ).class;
  const compatibilityName = sessionMoveActive
    ? 'SessionMoveCompatibility'
    : eventWriteActive
      ? 'EventWriteCompatibility'
      : sessionTurnActive
        ? 'SessionTurnCompatibility'
        : eventDataActive
          ? 'EventDataCompatibility'
          : projectActive
            ? 'ProjectCompatibility'
            : connectionsActive
              ? 'GoogleConnectionCompatibility'
              : settingsActive
                ? 'SettingsCompatibility'
                : automationActive
                  ? 'SessionAutomationCompatibility'
                  : workspaceActive
                    ? 'GoogleWorkspaceCompatibility'
                    : null;
  const problems = compareImplementations(
    facadeImplementations(readFileSync(join(root, FACADE), 'utf8'), compatibilityName, true),
    record.methods,
  );
  const base = baseRecord(root);
  // A forwarding override can silently change the target while hiding a guarded base method.
  const owned = new Set(
    [
      ...Object.keys(SESSION_MOVE_COMPATIBILITY_SURFACE),
      ...Object.keys(workspaceCompatibilitySurface(sessionMove, 'SessionMoveCompatibility')),
      ...Object.keys(EVENT_WRITE_COMPATIBILITY_SURFACE),
      ...Object.keys(workspaceCompatibilitySurface(eventWrite, 'EventWriteCompatibility')),
      ...Object.keys(SESSION_TURN_COMPATIBILITY_SURFACE),
      ...Object.keys(workspaceCompatibilitySurface(sessionTurn, 'SessionTurnCompatibility')),
      ...Object.keys(EVENT_DATA_COMPATIBILITY_SURFACE),
      ...Object.keys(workspaceCompatibilitySurface(eventData, 'EventDataCompatibility')),
      ...Object.keys(PROJECT_COMPATIBILITY_SURFACE),
      ...Object.keys(workspaceCompatibilitySurface(project, 'ProjectCompatibility')),
      ...Object.keys(GOOGLE_CONNECTION_COMPATIBILITY_SURFACE),
      ...Object.keys(workspaceCompatibilitySurface(connections, 'GoogleConnectionCompatibility')),
      ...Object.keys(SETTINGS_COMPATIBILITY_SURFACE),
      ...Object.keys(WORKSPACE_COMPATIBILITY_SURFACE),
      ...Object.keys(AUTOMATION_COMPATIBILITY_SURFACE),
      ...Object.keys(workspaceCompatibilitySurface(workspace)),
      ...Object.keys(workspaceCompatibilitySurface(automation, 'SessionAutomationCompatibility')),
      ...Object.keys(workspaceCompatibilitySurface(base?.workspaceCompatibility ?? '')),
      ...Object.keys(
        workspaceCompatibilitySurface(
          base?.automationCompatibility ?? '',
          'SessionAutomationCompatibility',
        ),
      ),
    ].filter((name) => name !== 'class' && !name.startsWith('module: ')),
  );
  const source = ts.createSourceFile(
    FACADE,
    readFileSync(join(root, FACADE), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const facade = source.statements.find(
    (node) => ts.isClassDeclaration(node) && node.name?.text === 'EventStore',
  );
  if (facade && ts.isClassDeclaration(facade)) {
    for (const member of facade.members) {
      if (!member.name) continue;
      const name =
        ts.isIdentifier(member.name) || ts.isStringLiteralLike(member.name)
          ? member.name.text
          : member.name.getText(source);
      if (owned.has(name)) problems.push('Facade shadows compatibility member: ' + name);
    }
  }
  problems.push(...workspaceCompatibilityProblems(workspace, base?.workspaceCompatibility));
  problems.push(
    ...automationCompatibilityProblems(automation, base?.automationCompatibility, !workspaceActive),
  );
  problems.push(
    ...settingsCompatibilityProblems(
      settings,
      base?.settingsCompatibility,
      automationActive
        ? 'SessionAutomationCompatibility'
        : workspaceActive
          ? 'GoogleWorkspaceCompatibility'
          : null,
    ),
  );
  problems.push(
    ...googleConnectionCompatibilityProblems(
      connections,
      base?.googleConnectionCompatibility,
      settingsActive
        ? 'SettingsCompatibility'
        : automationActive
          ? 'SessionAutomationCompatibility'
          : workspaceActive
            ? 'GoogleWorkspaceCompatibility'
            : null,
    ),
  );
  problems.push(
    ...projectCompatibilityProblems(
      project,
      base?.projectCompatibility,
      connectionsActive
        ? 'GoogleConnectionCompatibility'
        : settingsActive
          ? 'SettingsCompatibility'
          : automationActive
            ? 'SessionAutomationCompatibility'
            : workspaceActive
              ? 'GoogleWorkspaceCompatibility'
              : null,
    ),
  );
  problems.push(
    ...eventDataCompatibilityProblems(
      eventData,
      base?.eventDataCompatibility,
      projectActive
        ? 'ProjectCompatibility'
        : connectionsActive
          ? 'GoogleConnectionCompatibility'
          : settingsActive
            ? 'SettingsCompatibility'
            : automationActive
              ? 'SessionAutomationCompatibility'
              : workspaceActive
                ? 'GoogleWorkspaceCompatibility'
                : null,
    ),
  );
  problems.push(
    ...sessionTurnCompatibilityProblems(
      sessionTurn,
      base?.sessionTurnCompatibility,
      eventDataActive
        ? 'EventDataCompatibility'
        : projectActive
          ? 'ProjectCompatibility'
          : connectionsActive
            ? 'GoogleConnectionCompatibility'
            : settingsActive
              ? 'SettingsCompatibility'
              : automationActive
                ? 'SessionAutomationCompatibility'
                : workspaceActive
                  ? 'GoogleWorkspaceCompatibility'
                  : null,
    ),
  );
  problems.push(
    ...eventWriteCompatibilityProblems(
      eventWrite,
      base?.eventWriteCompatibility,
      sessionTurnActive
        ? 'SessionTurnCompatibility'
        : eventDataActive
          ? 'EventDataCompatibility'
          : projectActive
            ? 'ProjectCompatibility'
            : connectionsActive
              ? 'GoogleConnectionCompatibility'
              : settingsActive
                ? 'SettingsCompatibility'
                : automationActive
                  ? 'SessionAutomationCompatibility'
                  : workspaceActive
                    ? 'GoogleWorkspaceCompatibility'
                    : null,
    ),
  );
  problems.push(
    ...sessionMoveCompatibilityProblems(
      sessionMove,
      base?.sessionMoveCompatibility,
      eventWriteActive
        ? 'EventWriteCompatibility'
        : sessionTurnActive
          ? 'SessionTurnCompatibility'
          : eventDataActive
            ? 'EventDataCompatibility'
            : projectActive
              ? 'ProjectCompatibility'
              : connectionsActive
                ? 'GoogleConnectionCompatibility'
                : settingsActive
                  ? 'SettingsCompatibility'
                  : automationActive
                    ? 'SessionAutomationCompatibility'
                    : workspaceActive
                      ? 'GoogleWorkspaceCompatibility'
                      : null,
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

/** Only an actual facade method establishes the original extraction baseline.
 * @param {string} text */
export function hasFacadeAutomation(text) {
  const source = ts.createSourceFile(FACADE, text, ts.ScriptTarget.Latest, true);
  const facade = source.statements.find(
    (node) => ts.isClassDeclaration(node) && node.name?.text === 'EventStore',
  );
  return (
    !!facade &&
    ts.isClassDeclaration(facade) &&
    facade.members.some(
      (member) =>
        ts.isMethodDeclaration(member) &&
        member.name.getText(source) === 'setSessionAutomation' &&
        !!member.body,
    )
  );
}

/** @param {string} text */
function hasFacadeSettings(text) {
  const source = ts.createSourceFile(FACADE, text, ts.ScriptTarget.Latest, true);
  const cls = source.statements.find(
    (n) => ts.isClassDeclaration(n) && n.name?.text === 'EventStore',
  );
  return (
    !!cls &&
    ts.isClassDeclaration(cls) &&
    cls.members.some(
      (n) =>
        ts.isMethodDeclaration(n) && n.name.getText(source) === 'getVeritySettings' && !!n.body,
    )
  );
}

/** @param {string} text */
function hasFacadeGoogleConnections(text) {
  const source = ts.createSourceFile(FACADE, text, ts.ScriptTarget.Latest, true);
  const cls = source.statements.find(
    (n) => ts.isClassDeclaration(n) && n.name?.text === 'EventStore',
  );
  return (
    !!cls &&
    ts.isClassDeclaration(cls) &&
    cls.members.some(
      (n) =>
        ts.isMethodDeclaration(n) &&
        n.name.getText(source) === 'getGoogleServiceCredentials' &&
        !!n.body,
    )
  );
}

/** @param {string} text */
function hasFacadeSessionMove(text) {
  const source = ts.createSourceFile(FACADE, text, ts.ScriptTarget.Latest, true);
  const cls = source.statements.find(
    (n) => ts.isClassDeclaration(n) && n.name?.text === 'EventStore',
  );
  return (
    !!cls &&
    ts.isClassDeclaration(cls) &&
    cls.members.some(
      (n) =>
        ts.isMethodDeclaration(n) && n.name.getText(source) === 'prepareSessionMove' && !!n.body,
    )
  );
}

/** @param {string} text */
function hasFacadeEventWrite(text) {
  const source = ts.createSourceFile(FACADE, text, ts.ScriptTarget.Latest, true);
  const cls = source.statements.find(
    (n) => ts.isClassDeclaration(n) && n.name?.text === 'EventStore',
  );
  return (
    !!cls &&
    ts.isClassDeclaration(cls) &&
    cls.members.some(
      (n) => ts.isMethodDeclaration(n) && n.name.getText(source) === 'appendEvent' && !!n.body,
    )
  );
}

/** @param {string} text */
function hasFacadeSessionTurn(text) {
  const source = ts.createSourceFile(FACADE, text, ts.ScriptTarget.Latest, true);
  const cls = source.statements.find(
    (n) => ts.isClassDeclaration(n) && n.name?.text === 'EventStore',
  );
  return (
    !!cls &&
    ts.isClassDeclaration(cls) &&
    cls.members.some(
      (n) => ts.isMethodDeclaration(n) && n.name.getText(source) === 'listRunningTurns' && !!n.body,
    )
  );
}

/** @param {string} text */
function hasFacadeEventData(text) {
  const source = ts.createSourceFile(FACADE, text, ts.ScriptTarget.Latest, true);
  const cls = source.statements.find(
    (n) => ts.isClassDeclaration(n) && n.name?.text === 'EventStore',
  );
  return (
    !!cls &&
    ts.isClassDeclaration(cls) &&
    cls.members.some(
      (n) =>
        ts.isMethodDeclaration(n) && n.name.getText(source) === 'getBoundedHistory' && !!n.body,
    )
  );
}

/** @param {string} text */
function hasFacadeProjects(text) {
  const source = ts.createSourceFile(FACADE, text, ts.ScriptTarget.Latest, true);
  const cls = source.statements.find(
    (n) => ts.isClassDeclaration(n) && n.name?.text === 'EventStore',
  );
  return (
    !!cls &&
    ts.isClassDeclaration(cls) &&
    cls.members.some(
      (n) => ts.isMethodDeclaration(n) && n.name.getText(source) === 'getProject' && !!n.body,
    )
  );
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
    sessionMoveCompatibility: execFileSync(
      'git',
      ['ls-tree', '--name-only', ref, SESSION_MOVE_COMPATIBILITY],
      options,
    ).trim()
      ? execFileSync('git', ['show', ref + ':' + SESSION_MOVE_COMPATIBILITY], options)
      : hasFacadeSessionMove(execFileSync('git', ['show', ref + ':' + FACADE], options))
        ? undefined
        : '',
    eventWriteCompatibility: execFileSync(
      'git',
      ['ls-tree', '--name-only', ref, EVENT_WRITE_COMPATIBILITY],
      options,
    ).trim()
      ? execFileSync('git', ['show', ref + ':' + EVENT_WRITE_COMPATIBILITY], options)
      : hasFacadeEventWrite(execFileSync('git', ['show', ref + ':' + FACADE], options))
        ? undefined
        : '',
    sessionTurnCompatibility: execFileSync(
      'git',
      ['ls-tree', '--name-only', ref, SESSION_TURN_COMPATIBILITY],
      options,
    ).trim()
      ? execFileSync('git', ['show', ref + ':' + SESSION_TURN_COMPATIBILITY], options)
      : hasFacadeSessionTurn(execFileSync('git', ['show', ref + ':' + FACADE], options))
        ? undefined
        : '',
    eventDataCompatibility: execFileSync(
      'git',
      ['ls-tree', '--name-only', ref, EVENT_DATA_COMPATIBILITY],
      options,
    ).trim()
      ? execFileSync('git', ['show', ref + ':' + EVENT_DATA_COMPATIBILITY], options)
      : hasFacadeEventData(execFileSync('git', ['show', ref + ':' + FACADE], options))
        ? undefined
        : '',
    projectCompatibility: execFileSync(
      'git',
      ['ls-tree', '--name-only', ref, PROJECT_COMPATIBILITY],
      options,
    ).trim()
      ? execFileSync('git', ['show', ref + ':' + PROJECT_COMPATIBILITY], options)
      : hasFacadeProjects(execFileSync('git', ['show', ref + ':' + FACADE], options))
        ? undefined
        : '',
    googleConnectionCompatibility: execFileSync(
      'git',
      ['ls-tree', '--name-only', ref, GOOGLE_CONNECTION_COMPATIBILITY],
      options,
    ).trim()
      ? execFileSync('git', ['show', ref + ':' + GOOGLE_CONNECTION_COMPATIBILITY], options)
      : hasFacadeGoogleConnections(execFileSync('git', ['show', ref + ':' + FACADE], options))
        ? undefined
        : '',
    settingsCompatibility: execFileSync(
      'git',
      ['ls-tree', '--name-only', ref, SETTINGS_COMPATIBILITY],
      options,
    ).trim()
      ? execFileSync('git', ['show', ref + ':' + SETTINGS_COMPATIBILITY], options)
      : hasFacadeSettings(execFileSync('git', ['show', ref + ':' + FACADE], options))
        ? undefined
        : '',
    automationCompatibility: execFileSync(
      'git',
      ['ls-tree', '--name-only', ref, AUTOMATION_COMPATIBILITY],
      options,
    ).trim()
      ? execFileSync('git', ['show', ref + ':' + AUTOMATION_COMPATIBILITY], options)
      : hasFacadeAutomation(execFileSync('git', ['show', ref + ':' + FACADE], options))
        ? undefined
        : '',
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

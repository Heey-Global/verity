import ts from 'typescript';

/** @param {ts.Expression | undefined} expression @param {ts.Node} member */
export function isCurrentDatabaseWiring(expression, member) {
  return (
    ts.isGetAccessorDeclaration(member) &&
    ts.isIdentifier(member.name) &&
    member.name.text === 'db' &&
    member.modifiers?.length === 1 &&
    member.modifiers[0].kind === ts.SyntaxKind.PrivateKeyword &&
    expression &&
    ts.isCallExpression(expression) &&
    !ts.isOptionalChain(expression) &&
    !expression.typeArguments?.length &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === 'egressDestinationDb' &&
    expression.arguments.length === 1 &&
    isThisProperty(expression.arguments[0], 'rootDb') &&
    member
      .getSourceFile()
      .statements.some(
        (statement) =>
          ts.isImportDeclaration(statement) &&
          ts.isStringLiteral(statement.moduleSpecifier) &&
          statement.moduleSpecifier.text === './egress-destination-mutation.js' &&
          statement.importClause &&
          !statement.importClause.isTypeOnly &&
          statement.importClause.namedBindings &&
          ts.isNamedImports(statement.importClause.namedBindings) &&
          statement.importClause.namedBindings.elements.some(
            (element) =>
              !element.isTypeOnly &&
              !element.propertyName &&
              element.name.text === 'egressDestinationDb',
          ),
      )
  );
}

/** A getter constructs a fresh store bound to the database active at access time.
 * @param {ts.Expression | undefined} expression
 * @param {ts.Node} member
 */
export function isStoreGetterWiring(expression, member) {
  if (
    !ts.isGetAccessorDeclaration(member) ||
    member.modifiers?.length ||
    !expression ||
    !ts.isNewExpression(expression) ||
    !ts.isIdentifier(expression.expression) ||
    expression.typeArguments?.length ||
    !member.type ||
    !ts.isTypeReferenceNode(member.type) ||
    !ts.isIdentifier(member.type.typeName) ||
    member.type.typeName.text !== expression.expression.text ||
    member.type.typeArguments?.length
  ) {
    return false;
  }

  const args = expression.arguments ?? [];
  if (!isThisProperty(args[0], 'db')) return false;
  switch (expression.expression.text) {
    case 'ProjectSandboxStore':
    case 'ProjectDopplerBindingStore':
    case 'SessionMoveStore':
      return args.length === 1;
    case 'UserProviderConnectionStore':
    case 'UserDopplerConnectionStore':
    case 'DopplerConnectionStore':
    case 'UserGithubAuthorizationStore':
    case 'UserGitIdentityStore':
    case 'GoogleAccountStore':
    case 'CalendarWatchStore':
      return args.length === 2 && isThisProperty(args[1], 'cipher');
    case 'ForgeConnectionStore':
      break;
    default:
      return false;
  }

  const mutation = args[2];
  return (
    isThisProperty(args[1], 'cipher') &&
    args.length === 3 &&
    mutation &&
    ts.isArrowFunction(mutation) &&
    !mutation.modifiers?.length &&
    isForwardingCallback(mutation, 'egressDestinationMutation', 1)
  );
}

/** @param {ts.Expression | undefined} expression @param {string} name */
function isThisProperty(expression, name) {
  return (
    expression &&
    ts.isPropertyAccessExpression(expression) &&
    !ts.isOptionalChain(expression) &&
    expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
    expression.name.text === name
  );
}

/** @param {ts.Expression | undefined} initializer @param {ts.Node} member */
export function isStoreWiring(initializer, member) {
  if (
    !initializer ||
    !ts.isNewExpression(initializer) ||
    !ts.isIdentifier(initializer.expression)
  ) {
    return false;
  }
  const storeName = initializer.expression.text;
  if (storeName === 'ProjectChangeFeed' || storeName === 'MessageProjectionStore') {
    if (
      !ts.isPropertyDeclaration(member) ||
      !member.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ReadonlyKeyword) ||
      member.modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword)
    )
      return false;
    if (initializer.arguments?.length !== (storeName === 'ProjectChangeFeed' ? 0 : 3)) return false;
    if (storeName === 'ProjectChangeFeed') return true;
  }
  if (storeName === 'EventWriteStore') {
    const [dependencies] = initializer.arguments ?? [];
    /** @type {Array<[string, number]>} */
    const callbacks = [
      ['currentDb', 0],
      ['isSessionDeleting', 1],
      ['externalizeToolResult', 1],
      ['enqueuePersistedMessageEvent', 4],
      ['scheduleMessageProjection', 0],
    ];
    return (
      ts.isPropertyDeclaration(member) &&
      ts.isIdentifier(member.name) &&
      member.name.text === 'eventWriteStore' &&
      member.modifiers?.length === 2 &&
      member.modifiers[0].kind === ts.SyntaxKind.PrivateKeyword &&
      member.modifiers[1].kind === ts.SyntaxKind.ReadonlyKeyword &&
      initializer.arguments?.length === 1 &&
      dependencies &&
      ts.isObjectLiteralExpression(dependencies) &&
      dependencies.properties.length === callbacks.length &&
      dependencies.properties.every((property, /** @type {number} */ index) => {
        const callback = callbacks[index];
        if (!callback) return false;
        const [name, arity] = callback;
        return (
          ts.isPropertyAssignment(property) &&
          ts.isIdentifier(property.name) &&
          property.name.text === name &&
          ts.isArrowFunction(property.initializer) &&
          !property.initializer.modifiers?.length &&
          (name === 'currentDb'
            ? property.initializer.parameters.length === 0 &&
              ts.isPropertyAccessExpression(property.initializer.body) &&
              !ts.isOptionalChain(property.initializer.body) &&
              property.initializer.body.expression.kind === ts.SyntaxKind.ThisKeyword &&
              property.initializer.body.name.text === 'db'
            : isForwardingCallback(property.initializer, name, arity))
        );
      })
    );
  }
  if (!storeName.endsWith('Store')) return false;
  return (initializer.arguments ?? []).every((argument, index) => {
    if (storeName === 'ProjectLifecycleStore' && index === 2) {
      return (
        ts.isPropertyAccessExpression(argument) &&
        argument.expression.kind === ts.SyntaxKind.ThisKeyword &&
        argument.name.text === 'projectChanges'
      );
    }
    if (!ts.isArrowFunction(argument)) return false;
    if (storeName === 'EgressDestinationStore' && index !== 1) {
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
    if (storeName === 'AttachmentStore') {
      if (index === 1) return isForwardingCallback(argument, 'putAttachment', 2);
      if (index === 2) return isForwardingCallback(argument, 'putTextBlob', 1);
    }
    if (storeName === 'MessageProjectionStore') {
      if (argument.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword))
        return false;
      if (index === 1) return isForwardingCallback(argument, 'listSessions', 0);
      if (index === 2) return isForwardingCallback(argument, 'scheduleMessageProjection', 0);
    }
    if (storeName === 'TurnRecordStore') {
      if (index === 1) return isForwardingCallback(argument, 'isSessionDeleting', 1);
      if (index === 2) return isForwardingCallback(argument, 'listRunningTurns', 0);
      if (index === 3) return isForwardingCallback(argument, 'promptInitiatorAt', 2);
    }
    if (index === 2 && storeName === 'HttpMcpConnectionStore')
      return isForwardingCallback(argument, 'egressDestinationMutation', 1);
    if (index === 2 && storeName === 'PreviewShareStore') {
      return isForwardingCallback(argument, 'getPublicPreviewShare', 1);
    }
    if (storeName === 'ProjectLifecycleStore') {
      if (index === 1) return isForwardingCallback(argument, 'getProject', 1);
      if (index === 3) return isForwardingCallback(argument, 'listProjects', 0);
      if (index === 4) return isForwardingCallback(argument, 'listProjectsByOwnerRepo', 3);
    }
    if (index === 1 && storeName === 'ProjectRepositoryStore') {
      return isForwardingCallback(argument, 'getProject', 1);
    }
    if (index === 1 && storeName === 'EventHistoryStore') {
      return isForwardingCallback(argument, 'getEventsBeforeSeq', 3);
    }
    if (index === 2 && storeName === 'EventHistoryStore') {
      return isForwardingCallback(argument, 'getEventsAfter', 2);
    }
    if (storeName === 'GoogleConnectionStore' && index >= 2) {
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
        ((storeName === 'GoogleWorkspaceStore' || storeName === 'GoogleConnectionStore') &&
          argument.body.name.text === 'googleAccounts') ||
        (argument.body.name.text === 'cipher' &&
          /^(AttendeeState|NetworkShare|HttpMcpConnection|PreviewShare)Store$/.test(storeName)) ||
        (storeName === 'ProjectTeamStore' &&
          ['cipher', 'projectChanges'].includes(argument.body.name.text)) ||
        (storeName === 'PlanImplementationStore' &&
          ['cipher', 'eventWrites', 'messageProjection'].includes(argument.body.name.text)))
    );
  });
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

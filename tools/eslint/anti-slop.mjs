function isConstAssertion(node) {
  return (
    node &&
    node.type === 'TSTypeReference' &&
    node.typeName &&
    node.typeName.type === 'Identifier' &&
    node.typeName.name === 'const'
  );
}

function isTypeAssertion(node) {
  return (
    node &&
    (node.type === 'TSAsExpression' || node.type === 'TSTypeAssertion') &&
    !isConstAssertion(node.typeAnnotation)
  );
}

function isEmptyObjectLiteral(node) {
  return node && node.type === 'ObjectExpression' && node.properties.length === 0;
}

export const noChainedTypeAssertions = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Reject chained type assertions such as `x as unknown as T` that discard type evidence.',
    },
    schema: [],
    messages: {
      chained:
        'Avoid chained type assertions (`as ... as ...`). Narrow the value or validate it with a schema at the boundary.',
    },
  },
  create(context) {
    function check(node) {
      if (!isTypeAssertion(node)) return;
      if (isTypeAssertion(node.expression)) {
        context.report({ node, messageId: 'chained' });
      }
    }
    return {
      TSAsExpression: check,
      TSTypeAssertion: check,
    };
  },
};

export const noConditionalEmptyObjectSpread = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Reject `...(cond ? { k: v } : {})` conditional empty object spreads.',
    },
    schema: [],
    messages: {
      emptySpread:
        'Avoid `...(condition ? { ... } : {})` spreads; assign optional properties explicitly or model distinct variants.',
    },
  },
  create(context) {
    return {
      SpreadElement(node) {
        const arg = node.argument;
        if (!arg || arg.type !== 'ConditionalExpression') return;
        if (isEmptyObjectLiteral(arg.consequent) || isEmptyObjectLiteral(arg.alternate)) {
          context.report({ node, messageId: 'emptySpread' });
        }
      },
    };
  },
};

export const noSilentEmptyCatch = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Reject empty catch blocks that silently swallow errors without an explanatory comment.',
    },
    schema: [],
    messages: {
      emptyCatch:
        'Do not silently swallow errors in an empty catch block; handle/rethrow or add a brief comment explaining why ignoring is safe.',
    },
  },
  create(context) {
    const source = context.sourceCode;
    return {
      CatchClause(node) {
        if (!node.body || node.body.body.length > 0) return;
        const comments = source.getCommentsInside ? source.getCommentsInside(node.body) : [];
        if (comments.length > 0) return;
        context.report({ node: node.body, messageId: 'emptyCatch' });
      },
    };
  },
};

export const antiSlopPlugin = {
  meta: { name: 'anti-slop' },
  rules: {
    'no-chained-type-assertions': noChainedTypeAssertions,
    'no-conditional-empty-object-spread': noConditionalEmptyObjectSpread,
    'no-silent-empty-catch': noSilentEmptyCatch,
  },
};

export default antiSlopPlugin;

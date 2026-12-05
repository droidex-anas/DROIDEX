function isStableExpression(node) {
  if (!node) return false;
  switch (node.type) {
    case 'Identifier':
    case 'Literal':
    case 'ThisExpression':
      return true;
    case 'MemberExpression':
      return (
        isStableExpression(node.object) && (!node.computed || isStableExpression(node.property))
      );
    case 'ChainExpression':
    case 'TSAsExpression':
    case 'TSTypeAssertion':
    case 'TSNonNullExpression':
    case 'TSSatisfiesExpression':
      return isStableExpression(node.expression);
    default:
      return false;
  }
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'reject nullish coalescing expressions whose fallback is the same expression',
    },
    schema: [],
    messages: {
      selfNullish:
        '`{{expression}} ?? {{expression}}` can never use the fallback; remove the duplication.',
    },
  },
  create(context) {
    const source = context.sourceCode;
    return {
      LogicalExpression(node) {
        if (node.operator !== '??') return;
        if (!isStableExpression(node.left) || !isStableExpression(node.right)) return;
        const left = source.getText(node.left);
        if (left !== source.getText(node.right)) return;
        context.report({ node, messageId: 'selfNullish', data: { expression: left } });
      },
    };
  },
};

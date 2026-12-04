export default {
  meta: {
    type: 'problem',
    docs: { description: 'reject nullish coalescing expressions whose fallback is the same expression' },
    schema: [],
    messages: {
      selfNullish: '`{{expression}} ?? {{expression}}` can never use the fallback; remove the duplication.',
    },
  },
  create(context) {
    const source = context.sourceCode;
    return {
      LogicalExpression(node) {
        if (node.operator !== '??') return;
        const left = source.getText(node.left);
        if (left !== source.getText(node.right)) return;
        context.report({ node, messageId: 'selfNullish', data: { expression: left } });
      },
    };
  },
};

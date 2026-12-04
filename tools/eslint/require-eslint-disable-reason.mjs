const DISABLE_COMMENT = /^\s*eslint-disable(?:-next-line|-line)?\b/;

export default {
  meta: {
    type: 'suggestion',
    docs: { description: 'require eslint disable comments to carry an inline reason after --' },
    schema: [],
    messages: {
      missingReason: 'Add a concise reason after `--` for this eslint disable.',
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (!DISABLE_COMMENT.test(comment.value)) continue;
          if (!comment.value.includes('--')) {
            context.report({ loc: comment.loc, messageId: 'missingReason' });
          }
        }
      },
    };
  },
};

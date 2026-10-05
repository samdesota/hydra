// Only compiler-emitted static template literals may enter Solid's HTML sink.
// User titles/names remain Solid text nodes and never pass through this policy.
export default function solidTrusted({types: t, template}) {
  return {visitor: {Program: {exit(program) {
    const names = new Set();
    for (const statement of program.node.body) {
      if (!t.isImportDeclaration(statement) || statement.source.value !== 'solid-js/web') continue;
      for (const specifier of statement.specifiers) {
        if (t.isImportSpecifier(specifier) && specifier.imported.name === 'template') names.add(specifier.local.name);
      }
    }
    const literals = [];
    program.traverse({CallExpression(path) {
      if (!t.isIdentifier(path.node.callee) || !names.has(path.node.callee.name)) return;
      let value = path.node.arguments[0];
      if (t.isTemplateLiteral(value) && value.expressions.length === 0) value = t.stringLiteral(value.quasis[0].value.cooked);
      if (!t.isStringLiteral(value)) throw path.buildCodeFrameError('Solid HTML templates must be static');
      literals.push(value.value);
      path.node.arguments[0] = t.callExpression(t.identifier('__hydraHtml'), [value]);
    }});
    if (!literals.length) return;
    program.pushContainer('body', template.statements.ast(`
      var __hydraPolicy;
      function __hydraHtml(value) {
        if (!globalThis.trustedTypes) return value;
        if (!__hydraPolicy) __hydraPolicy = trustedTypes.createPolicy('hydra-shell', {
          createHTML(input) {
            if (!${JSON.stringify(literals)}.includes(input)) throw new Error('Non-static shell template');
            return input;
          }
        });
        return __hydraPolicy.createHTML(value);
      }
    `));
  }}}};
}

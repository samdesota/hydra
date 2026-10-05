// Only compiler-emitted static template literals may enter Solid's HTML sink.
// User titles/names remain Solid text nodes and never pass through this policy.
export default function solidTrusted({types: t}) {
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
    // Register before Solid's eager template initializers run. Imports are
    // bundled into a single private runtime, including across component modules.
    const register = program.scope.generateUidIdentifier('registerTemplates');
    program.unshiftContainer('body', [
      t.importDeclaration([t.importSpecifier(register, t.identifier('registerTemplates'))], t.stringLiteral('hydra:static-html')),
      t.variableDeclaration('const', [t.variableDeclarator(t.identifier('__hydraHtml'),
        t.callExpression(register, [t.arrayExpression(literals.map(value => t.stringLiteral(value)))]))]),
    ]);
  }}}};
}

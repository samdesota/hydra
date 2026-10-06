// Private to the bundled shell. Only the compiler calls registerTemplates.
// Every component shares one policy; neither the policy nor its allowlist is global.
const approved = new Set();
let policy;
export function registerTemplates(templates) {
  const local = new Set(templates);
  for (const value of local) approved.add(value);
  return value => {
    if (!local.has(value)) throw new Error('Non-static shell template');
    if (!globalThis.trustedTypes) return value;
    policy ??= trustedTypes.createPolicy('hydra-shell', {
      createHTML(input) {
        if (!approved.has(input)) throw new Error('Non-static shell template');
        return input;
      },
    });
    return policy.createHTML(value);
  };
}

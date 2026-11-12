// Opaque app documents cannot perform native form navigations. Keep normal
// Solid onSubmit handlers and constraint validation usable without granting
// allow-forms or weakening the document's sandbox/CSP.
export function enableAppForms() {
  const submit = (form: HTMLFormElement, submitter?: HTMLElement | null) => {
    if (submitter && (!(submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement) || submitter.form !== form))
      throw new TypeError('Submitter must belong to this form');
    if (!form.noValidate && !(submitter as HTMLButtonElement | null)?.formNoValidate && !form.reportValidity()) return;
    form.dispatchEvent(new SubmitEvent('submit', {bubbles: true, cancelable: true, submitter}));
  };
  HTMLFormElement.prototype.requestSubmit = function(submitter?: HTMLElement) {submit(this, submitter);};
  window.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0) return;
    const control = (event.target as Element)?.closest?.('button,input') as HTMLButtonElement | HTMLInputElement | null;
    if (!control?.form || control.disabled || !['submit', 'image'].includes(control.type)) return;
    event.preventDefault(); submit(control.form, control);
  });
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.key !== 'Enter' || event.isComposing) return;
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.form || !['text', 'search', 'email', 'url', 'tel', 'password', 'number'].includes(input.type)) return;
    const button = [...input.form.elements].find(element =>
      (element instanceof HTMLButtonElement || element instanceof HTMLInputElement) && element.type === 'submit' && !element.disabled) as HTMLElement | undefined;
    event.preventDefault(); submit(input.form, button);
  });
}

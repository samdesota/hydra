// Decide once at first contact, including contacts that belong to a card.
export function gestureOwner() {
  let owner: boolean | undefined;
  return {
    reset() {owner = undefined;},
    cancel() {owner = false;},
    update(contacts: number, cancelled: boolean, background: () => boolean) {
      if (cancelled) owner = false;
      else if (contacts && owner === undefined) owner = background();
      const active = !!owner && contacts === 2 && !cancelled;
      if (!contacts) owner = undefined;
      return active;
    },
  };
}

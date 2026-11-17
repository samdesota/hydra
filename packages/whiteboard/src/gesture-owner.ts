// Decide once at first contact, including contacts that belong to a card.
// The gesture is active only while exactly `fingers` contacts are down.
export function gestureOwner() {
  let owner: boolean | undefined;
  return {
    reset() {owner = undefined;},
    cancel() {owner = false;},
    update(contacts: number, cancelled: boolean, background: () => boolean, fingers = 2) {
      if (cancelled) owner = false;
      else if (contacts && owner === undefined) owner = background();
      const active = !!owner && contacts === fingers && !cancelled;
      if (!contacts) owner = undefined;
      return active;
    },
  };
}

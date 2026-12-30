// Messages pushed from outside a provider's event stream, such as follow-ups
// from the user, read in one loop together with that stream.
export function inbox() {
  const queue = []; let wake;
  return {
    get size() {return queue.length;},
    push(value) {queue.push(value); wake?.();},
    // Yields {value} for pushed values and {message} for the stream's own, until the stream ends.
    async *merge(stream) {
      const iterator = stream[Symbol.asyncIterator]();
      try {
        let next = iterator.next();
        next.catch(() => {});
        while (true) {
          if (queue.length) {yield {value: queue.shift()}; continue;}
          const pushed = new Promise(resolve => {wake = resolve;});
          const received = await Promise.race([next, pushed.then(() => null)]);
          if (!received) continue;
          if (received.done) return;
          yield {message: received.value};
          next = iterator.next(); next.catch(() => {});
        }
      } finally {
        wake = undefined;
        // Not awaited: a stream waiting for its next message cannot return yet.
        void iterator.return?.()?.catch?.(() => {});
      }
    },
  };
}

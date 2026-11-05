// Positions count UTF-16 code units, matching the retained JavaScript log.
// 16K units remain below 100 KiB even after worst-case JSON escaping.
export function outputChunk(log, offset, end = log.length) {
  if (!Number.isSafeInteger(end) || !Number.isSafeInteger(offset) || offset < 0 || offset > end || end > log.length) throw new Error('Invalid output position');
  let next = Math.min(offset + 16384, end);
  if (next < end && /[\uD800-\uDBFF]/.test(log[next - 1])) next--;
  return {data: log.slice(offset, next), offset, next};
}

// Only one chunk may be outstanding. Acknowledgements mean the terminal has
// consumed it, not merely that the network accepted it.
export function streamTerminal(source, send, cursor = 0) {
  let position = Number.isSafeInteger(cursor) && cursor >= 0 && cursor <= source.state().length ? cursor : 0;
  let pending, ended = false;
  const state = source.state();
  send({type: 'history', offset: position, cols: state.cols, rows: state.rows});
  function pump() {
    if (pending !== undefined) return;
    const state = source.state();
    if (position < state.length) {
      ended = false;
      const chunk = source.read(position);
      pending = chunk.next;
      send({type: 'output', ...chunk});
    } else if (state.finished) {if (!ended) {ended = true; send({type: 'exit'});}}
    else send({type: 'caught-up', offset: position});
  }
  return {pump, ack(offset) {
    if (pending === undefined || offset !== pending) throw new Error('Invalid output acknowledgement');
    position = pending; pending = undefined; pump();
  }};
}

// Positions count UTF-16 code units, matching the retained JavaScript log.
// 16K units remain below 100 KiB even after worst-case JSON escaping.
export function outputChunk(log, offset, end = log.length) {
  if (!Number.isSafeInteger(end) || !Number.isSafeInteger(offset) || offset < 0 || offset > end || end > log.length) throw new Error('Invalid output position');
  let next = Math.min(offset + 16384, end);
  if (next < end && /[\uD800-\uDBFF]/.test(log[next - 1])) next--;
  return {data: log.slice(offset, next), offset, next};
}

// Unacknowledged output is limited to a window of UTF-16 units. 512K units
// is at most 32 chunks (< 3.2 MiB of JSON), well under the socket buffer cap,
// while avoiding a round trip per chunk during replay. Acknowledgements mean
// the terminal has consumed output, not merely that the network accepted it;
// one acknowledgement may cover several chunks.
export const OUTPUT_WINDOW = 512 * 1024;
// A client starting from nothing, or too far behind, receives a rendered
// snapshot (when the source provides one) instead of the raw log.
export const SNAPSHOT_BACKLOG = 2 * OUTPUT_WINDOW;
export async function streamTerminal(source, send, cursor = 0, window = OUTPUT_WINDOW) {
  let position = Number.isSafeInteger(cursor) && cursor >= 0 && cursor <= source.state().length ? cursor : 0;
  let snapshot;
  if (source.snapshot && (position === 0 || source.state().length - position > SNAPSHOT_BACKLOG)) {
    snapshot = await source.snapshot();
    position = snapshot.offset;
  }
  let sent = position, ended = false;
  const pending = [];
  const state = snapshot || source.state();
  send({type: 'history', offset: position, cols: state.cols, rows: state.rows, ...(snapshot && {snapshot: snapshot.data})});
  function pump() {
    const state = source.state();
    while (sent < state.length && sent - position < window) {
      ended = false;
      const chunk = source.read(sent);
      pending.push(chunk.next); sent = chunk.next;
      send({type: 'output', ...chunk});
    }
    if (pending.length) return;
    if (state.finished) {if (!ended) {ended = true; send({type: 'exit'});}}
    else send({type: 'caught-up', offset: position});
  }
  return {pump, ack(offset) {
    const index = pending.indexOf(offset);
    if (index < 0) throw new Error('Invalid output acknowledgement');
    pending.splice(0, index + 1); position = offset; pump();
  }};
}

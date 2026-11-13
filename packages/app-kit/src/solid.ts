import {createSignal, getOwner, onCleanup, type Accessor} from 'solid-js';
import type {FunctionStream} from './functions.ts';
export {createGatewayQuery, createCommandDispatcher} from '@438d/hyapp/solid';
// Reactive state for one streaming function at a time. `start` cancels any
// previous stream; leaving the component cancels the current one.
//   const answer = createFunctionStream<string>();
//   answer.start(app.stream('ask', {question}));  <p>{answer.chunks().join('')}</p>
export function createFunctionStream<Chunk, Result = unknown>(): {
  chunks: Accessor<Chunk[]>; result: Accessor<Result | undefined>; error: Accessor<unknown>; running: Accessor<boolean>;
  start(stream: FunctionStream<Chunk, Result>): Promise<void>; cancel(): void;
} {
  const [chunks, setChunks] = createSignal<Chunk[]>([]);
  const [result, setResult] = createSignal<Result>();
  const [error, setError] = createSignal<unknown>();
  const [running, setRunning] = createSignal(false);
  let current: FunctionStream<Chunk, Result> | undefined;
  function cancel() {current?.cancel(); current = undefined; setRunning(false);}
  async function start(stream: FunctionStream<Chunk, Result>) {
    cancel(); current = stream;
    setChunks([]); setResult(undefined); setError(undefined); setRunning(true);
    try {
      for await (const chunk of stream) {if (current !== stream) return; setChunks(previous => [...previous, chunk]);}
      const value = await stream.result;
      if (current === stream) setResult(() => value);
    } catch (failure) {if (current === stream) setError(() => failure);}
    finally {if (current === stream) {current = undefined; setRunning(false);}}
  }
  if (getOwner()) onCleanup(cancel);
  return {chunks, result, error, running, start, cancel};
}

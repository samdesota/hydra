import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {InferQueryResult, Query} from '@438d/hydb';
import type {CommandRegistry, GatewayClient, RegistryCommandInput, RegistryCommandName, RegistryCommandResult} from '@438d/hyapp';
import type {FunctionStream} from './functions.ts';

// React bindings for the AppKit gateway (the react-shadcn kit's equivalent of
// @hydra/app-kit/solid). They manage subscriptions with effects, so leaving a
// component releases its live queries and cancels its streams.

export type GatewayQueryState<Result> = {data: Result | undefined; loading: boolean; error: unknown; refetch(): void};

/**
 * A live query: fetches once, then follows changes through the gateway (no
 * polling). Pass a query registered in model.ts `reads`; it must be a stable
 * module-level value, not one rebuilt on every render.
 *   const notes = useGatewayQuery(app.client, noteQuery);  notes.data?.map(...)
 */
export function useGatewayQuery<Registry extends CommandRegistry, QueryValue extends Query<any>>(client: GatewayClient<Registry>, query: QueryValue): GatewayQueryState<InferQueryResult<QueryValue>> {
  type Result = InferQueryResult<QueryValue>;
  const [state, setState] = useState<{data: Result | undefined; loading: boolean; error: unknown}>({data: undefined, loading: true, error: undefined});
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true, delivered = false;
    setState(previous => ({...previous, loading: true, error: undefined}));
    const unsubscribe = client.subscribe(query, value => {
      if (!active) return; delivered = true;
      setState({data: value as Result, loading: false, error: undefined});
    }, cause => {if (active) setState(previous => ({...previous, loading: false, error: cause}));});
    void client.fetch(query).then(value => {
      if (active && !delivered) setState({data: value as Result, loading: false, error: undefined});
    }, cause => {if (active && !delivered) setState(previous => ({...previous, loading: false, error: cause}));});
    return () => {active = false; unsubscribe();};
  }, [client, query, revision]);
  const refetch = useCallback(() => setRevision(value => value + 1), []);
  return useMemo(() => ({...state, refetch}), [state, refetch]);
}

export type CommandDispatcher<Registry extends CommandRegistry> = (<Name extends RegistryCommandName<Registry>>(command: Name, input: RegistryCommandInput<Registry, Name>) => Promise<RegistryCommandResult<Registry, Name>>) & {isPending(command: RegistryCommandName<Registry>): boolean};

/** Dispatches named commands and tracks which ones are in flight (to disable buttons). */
export function useCommandDispatcher<Registry extends CommandRegistry>(client: GatewayClient<Registry>): CommandDispatcher<Registry> {
  const [pending, setPending] = useState<ReadonlyMap<string, number>>(new Map());
  const adjust = useCallback((command: string, change: number) => setPending(current => {
    const next = new Map(current), count = (next.get(command) ?? 0) + change;
    if (count > 0) next.set(command, count); else next.delete(command);
    return next;
  }), []);
  return useMemo(() => {
    const dispatch = async <Name extends RegistryCommandName<Registry>>(command: Name, input: RegistryCommandInput<Registry, Name>) => {
      adjust(command, 1);
      try {return await client.dispatch(command, input) as RegistryCommandResult<Registry, Name>;}
      finally {adjust(command, -1);}
    };
    return Object.assign(dispatch, {isPending: (command: RegistryCommandName<Registry>) => pending.has(command)});
  }, [client, pending, adjust]);
}

export type FunctionStreamState<Chunk, Result> = {
  chunks: Chunk[]; result: Result | undefined; error: unknown; running: boolean;
  start(stream: FunctionStream<Chunk, Result>): Promise<void>; cancel(): void;
};

/**
 * One streaming function at a time. `start` cancels any previous stream;
 * unmounting cancels the current one.
 *   const answer = useFunctionStream<string>();
 *   answer.start(app.stream('ask', {question}));  <p>{answer.chunks.join('')}</p>
 */
export function useFunctionStream<Chunk, Result = unknown>(): FunctionStreamState<Chunk, Result> {
  const [state, setState] = useState<{chunks: Chunk[]; result: Result | undefined; error: unknown; running: boolean}>({chunks: [], result: undefined, error: undefined, running: false});
  const current = useRef<FunctionStream<Chunk, Result> | undefined>(undefined);
  const cancel = useCallback(() => {
    current.current?.cancel(); current.current = undefined;
    setState(previous => previous.running ? {...previous, running: false} : previous);
  }, []);
  const start = useCallback(async (stream: FunctionStream<Chunk, Result>) => {
    current.current?.cancel(); current.current = stream;
    setState({chunks: [], result: undefined, error: undefined, running: true});
    try {
      for await (const chunk of stream) {
        if (current.current !== stream) return;
        setState(previous => ({...previous, chunks: [...previous.chunks, chunk]}));
      }
      const value = await stream.result;
      if (current.current === stream) setState(previous => ({...previous, result: value}));
    } catch (failure) {
      if (current.current === stream) setState(previous => ({...previous, error: failure}));
    } finally {
      if (current.current === stream) {current.current = undefined; setState(previous => ({...previous, running: false}));}
    }
  }, []);
  useEffect(() => () => {current.current?.cancel(); current.current = undefined;}, []);
  return useMemo(() => ({...state, start, cancel}), [state, start, cancel]);
}

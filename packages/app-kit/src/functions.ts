import type {z} from 'zod';
// Backend function contracts live in model.ts so the frontend and server share
// names and types. Handlers run on the server, outside database transactions,
// and may use Node APIs, secrets and outbound network requests. A contract with
// a `chunk` schema is a streaming function: its handler is an async generator
// whose yielded chunks reach the app while the work continues.
export type FunctionContract = {input: z.ZodType; output?: z.ZodType; chunk?: z.ZodType};
export type FunctionContracts = Record<string, FunctionContract>;
export type FunctionInput<Contract extends FunctionContract> = z.input<Contract['input']>;
export type FunctionResult<Contract extends FunctionContract> = Contract extends {output: infer Output extends z.ZodType} ? z.output<Output> : unknown;
export type FunctionChunk<Contract extends FunctionContract> = Contract extends {chunk: infer Chunk extends z.ZodType} ? z.output<Chunk> : never;
export type StreamingFunctionName<Contracts extends FunctionContracts> = Extract<{[Name in keyof Contracts]: Contracts[Name] extends {chunk: z.ZodType} ? Name : never}[keyof Contracts], string>;
// A running streaming function. Iterate it for chunks; `result` settles with the
// handler's return value. Breaking out of the loop or `cancel()` stops the
// server handler (its `signal` aborts).
export interface FunctionStream<Chunk, Result = unknown> extends AsyncIterable<Chunk> {
  readonly result: Promise<Result>;
  cancel(): void;
}
export function defineFunctions<const Contracts extends FunctionContracts>(contracts: Contracts) {return contracts;}

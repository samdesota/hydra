import type {z} from 'zod';
// Backend function contracts live in model.ts so the frontend and server share
// names and types. Handlers run on the server, outside database transactions,
// and may use Node APIs, secrets and outbound network requests.
export type FunctionContract = {input: z.ZodType; output?: z.ZodType};
export type FunctionContracts = Record<string, FunctionContract>;
export type FunctionInput<Contract extends FunctionContract> = z.input<Contract['input']>;
export type FunctionResult<Contract extends FunctionContract> = Contract extends {output: infer Output extends z.ZodType} ? z.output<Output> : unknown;
export function defineFunctions<const Contracts extends FunctionContracts>(contracts: Contracts) {return contracts;}

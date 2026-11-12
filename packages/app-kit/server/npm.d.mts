export function findNpm(): Promise<string>;
export function npmCommand(): Promise<[string, string]>;
export function runNpm(args: string[], options: {cwd: string; signal?: AbortSignal; timeout?: number}): Promise<string>;

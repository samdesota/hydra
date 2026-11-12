export type Source = {hash: string; files: {path: string; bytes: Buffer}[]};
export function readSource(directory: string): Promise<Source>;
export function writeSource(directory: string, source: Source): Promise<void>;
export function copySource(from: string, to: string): Promise<string>;

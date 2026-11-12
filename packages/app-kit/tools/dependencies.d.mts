export const hostPackages: string[];
export function hostModulesDirectory(): string;
export function linkHostPackages(modules: string, hostModules?: string): Promise<void>;
export function installDependencies(directory: string, options?: {signal?: AbortSignal}): Promise<{packages: string[]}>;
export function clearQuarantine(folder: string): Promise<void>;

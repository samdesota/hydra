export const appUrl = (id: string) => {if (!/^[a-z][a-z0-9-]{0,63}$/.test(id)) throw new Error('Invalid app installation'); return `hydra-app://${id}`;};
export function appIdFromUrl(url: string): string | undefined {return /^hydra-app:\/\/([a-z][a-z0-9-]{0,63})$/.exec(url)?.[1];}

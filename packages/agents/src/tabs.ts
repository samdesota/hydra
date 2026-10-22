const identity = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const agentTabUrl = (id: string) => `hydra-agent://${id}`;
export function agentIdFromUrl(url: string): string | undefined {
  return new RegExp(`^hydra-agent://(${identity})$`).exec(url)?.[1];
}

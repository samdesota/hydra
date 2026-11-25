import path from 'node:path';
import {z} from 'zod';
// Shared by the agent-side MCP tool and the server-side importer. Keep this
// module light: the tool imports it on every agent session start.
export const taskRequest = z.object({title: z.string().trim().min(1).max(200), description: z.string().trim().min(1).max(14000)}).strict();
export const taskInboxDirectory = (directory, sessionId) => path.join(directory, 'sessions', z.uuid().parse(sessionId) + '.tasks');
export const taskToolPath = path.join(import.meta.dirname, 'task-tool.mjs');

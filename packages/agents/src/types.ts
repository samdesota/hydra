export type Session = {approvalsReviewer?: 'user' | 'auto_review'; effort?: string; id: string; hostId: string; provider: string; model: string; title: string; folders: string[]; cursor: number; activeTurn: string; waiting?: boolean};
export type Attachment = {id: string; name: string; mimeType: string; size: number};
export type Turn = {id: string; number: number; prompt: string; attachments?: Attachment[]; final: string; status: string; error: string; startedAt: number; endedAt: number; toolCount: number; finalItemId: string};
export type Work = {id: string; itemId: string; turnId: string; position: number; kind: string; text: string; status: string; payload: string};
export type AgentEvent = {sequence: number} & ({type: 'turn'; turn: Turn} | {type: 'work'; item: Work} | {type: 'session'; title: string} | {type: 'waiting'; waiting: boolean});

export type WhiteboardContext = {boardId: string; cardId: string};

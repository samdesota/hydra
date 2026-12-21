// Hydra tools can wait for the user's approval, so providers must not give up on
// a quiet call after their usual minutes. Ending the turn still stops it.
export const TOOL_WAIT_MS = 24 * 60 * 60 * 1000;

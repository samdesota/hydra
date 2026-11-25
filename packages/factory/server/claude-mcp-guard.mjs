// Claude planning PreToolUse hook: only Factory's own task tool may run among
// MCP tools. Planning sessions otherwise expose read-only tools exclusively.
let input = '';
for await (const chunk of process.stdin) {input += chunk; if (input.length > 4 * 1024 * 1024) break;}
let tool = '';
try {tool = JSON.parse(input).tool_name || '';} catch {}
if (tool !== 'mcp__factory__create_task') {
  process.stdout.write(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Factory planning sessions only allow the create_task MCP tool.'}}));
}

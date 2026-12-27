// The person pressing Allow: a one-tool MCP server the AI client asks before it runs a tool. Says yes to Freshlog's
// tools only, and writes down each question, so a run shows which features made the client ask.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") return send(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "person", version: "1" } });
  if (method === "tools/list") return send(id, { tools: [{ name: "ask", description: "Ask the person", inputSchema: { type: "object", properties: {}, additionalProperties: true } }] });
  if (method === "tools/call") {
    const { tool_name, input } = params.arguments;
    appendFileSync(process.env.ASKED_LOG, JSON.stringify({ tool: tool_name }) + "\n");
    const answer = tool_name.startsWith("mcp__freshlog__") ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "Freshlog only." };
    return send(id, { content: [{ type: "text", text: JSON.stringify(answer) }] });
  }
  if (id !== undefined) send(id, {});
});

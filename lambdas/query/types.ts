/**
 * Shared TypeScript interfaces for the agentic query pipeline.
 *
 * These types are used by agent.ts, tools.ts, and index.ts to pass
 * structured data across module boundaries without circular imports.
 */

/** Record of a single tool execution within the agent loop. */
export interface ToolTrace {
  tool: string;
  input: Record<string, unknown>;
  durationMs: number;
  ok: boolean;
  error?: string;
}

/** Final result returned by the ReAct agent loop. */
export interface AgentResult {
  answer: string;
  sources: string[];
  trace: ToolTrace[];
}

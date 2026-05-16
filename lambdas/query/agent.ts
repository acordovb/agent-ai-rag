/**
 * ReAct agent loop for the agentic RAG query pipeline.
 *
 * Implements a minimal ReAct (Reason + Act) loop over the Bedrock Converse API
 * with tool use. The LLM decides when to call tools and when to stop; this
 * module only enforces the iteration cap and loop-detection guardrail.
 *
 * Key behaviours:
 *   - Runs up to MAX_AGENT_ITERATIONS Bedrock calls per request.
 *   - Executes ALL toolUse blocks in a single assistant turn before the next call.
 *   - On tool error: returns error as toolResult, does NOT abort the loop.
 *   - Detects repeated {tool, input} pairs: injects a hint instead of re-executing.
 *   - Collects source filenames from all search_knowledge_base results.
 */
import {
  BedrockRuntimeClient,
  ConverseCommand,
  type Message,
  type ContentBlock,
} from '@aws-sdk/client-bedrock-runtime';
import type { DocumentType } from '@smithy/types';
import { Logger } from '@aws-lambda-powertools/logger';
import { TOOL_CONFIG, executeTool } from './tools';
import { SYSTEM_PROMPT } from './prompt';
import type { AgentResult, ToolTrace } from './types';

const logger = new Logger({ serviceName: 'rag-agent' });

const bedrock = new BedrockRuntimeClient({});
const MODEL_ID = process.env.LLM_MODEL_ID ?? 'amazon.nova-pro-v1:0';
const MAX_ITERATIONS = parseInt(process.env.MAX_AGENT_ITERATIONS ?? '6', 10);

/** Hint injected when the exact same tool+input is seen 3 or more times. */
const LOOP_HINT =
  'Esta búsqueda ya se hizo y no devolvió información nueva. ' +
  'Probá una query distinta o respondé con lo que ya tenés.';

/**
 * Runs the ReAct agent loop for a single user question.
 *
 * @param question - The user's question (already validated by the handler).
 * @returns AgentResult with the final answer, collected sources, and execution trace.
 */
export async function runAgent(question: string): Promise<AgentResult> {
  const messages: Message[] = [
    { role: 'user', content: [{ text: question }] },
  ];
  const trace: ToolTrace[] = [];
  const sources = new Set<string>();

  // Loop-detection: maps JSON.stringify({tool, input}) → call count
  const seenCalls = new Map<string, number>();

  const agentStart = Date.now();

  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const response = await bedrock.send(
      new ConverseCommand({
        modelId: MODEL_ID,
        system: [{ text: SYSTEM_PROMPT }],
        messages,
        toolConfig: TOOL_CONFIG,
        inferenceConfig: { maxTokens: 1024, temperature: 0.2 },
      })
    );

    const assistantMessage = response.output?.message;
    if (!assistantMessage) {
      throw new Error('Empty response from Bedrock');
    }
    messages.push(assistantMessage);

    const stopReason = response.stopReason;
    const toolUseNames = (assistantMessage.content ?? [])
      .filter((b) => b.toolUse)
      .map((b) => b.toolUse!.name);

    logger.info('agent_iteration', { i, stopReason, toolUses: toolUseNames });

    if (stopReason === 'end_turn') {
      const text = extractText(assistantMessage.content ?? []);
      const totalMs = Date.now() - agentStart;
      logger.info('agent_finished', {
        iterations: i + 1,
        totalMs,
        sourcesCount: sources.size,
      });
      return { answer: text, sources: Array.from(sources), trace };
    }

    if (stopReason === 'tool_use') {
      const toolResults: ContentBlock[] = [];

      for (const block of assistantMessage.content ?? []) {
        if (!block.toolUse) continue;

        const { toolUseId, name, input } = block.toolUse;
        const toolName = name!;
        const toolInput = input as Record<string, unknown>;

        // Loop-detection: check if this exact call has been seen before
        const callKey = JSON.stringify({ tool: toolName, input: toolInput });
        const callCount = (seenCalls.get(callKey) ?? 0) + 1;
        seenCalls.set(callKey, callCount);

        if (callCount >= 3) {
          // Inject hint instead of executing the tool again
          logger.info('tool_executed', {
            tool: toolName,
            input: toolInput,
            durationMs: 0,
            ok: false,
            skipped: true,
          });
          toolResults.push({
            toolResult: {
              toolUseId: toolUseId!,
              content: [{ text: LOOP_HINT }],
              status: 'error',
            },
          });
          continue;
        }

        const start = Date.now();
        try {
          const result = await executeTool(toolName, toolInput);
          const durationMs = Date.now() - start;

          const traceEntry: ToolTrace = {
            tool: toolName,
            input: toolInput,
            durationMs,
            ok: true,
          };
          trace.push(traceEntry);
          logger.info('tool_executed', { ...traceEntry });

          // Collect sources from search results
          if (
            result !== null &&
            typeof result === 'object' &&
            Array.isArray((result as { chunks?: unknown[] }).chunks)
          ) {
            for (const c of (result as { chunks: { source?: string }[] }).chunks) {
              if (c.source) sources.add(c.source);
            }
          }

          toolResults.push({
            toolResult: {
              toolUseId: toolUseId!,
              content: [{ json: result as DocumentType }],
              status: 'success',
            },
          });
        } catch (err: unknown) {
          const errMessage = err instanceof Error ? err.message : String(err);
          const durationMs = Date.now() - start;

          const traceEntry: ToolTrace = {
            tool: toolName,
            input: toolInput,
            durationMs,
            ok: false,
            error: errMessage,
          };
          trace.push(traceEntry);
          logger.info('tool_executed', { ...traceEntry });

          toolResults.push({
            toolResult: {
              toolUseId: toolUseId!,
              content: [{ text: `Error: ${errMessage}` }],
              status: 'error',
            },
          });
        }
      }

      messages.push({ role: 'user', content: toolResults });
      continue;
    }

    // Unexpected stopReason (max_tokens, content_filtered, etc.)
    return {
      answer:
        'La respuesta fue truncada o filtrada. Reformulá tu pregunta y volvé a intentar.',
      sources: Array.from(sources),
      trace,
    };
  }

  logger.warn('agent_max_iterations_reached', {
    question: question.slice(0, 200),
    lastTools: trace.slice(-3).map((t) => t.tool),
  });

  return {
    answer:
      'No pude completar la consulta dentro del límite de iteraciones. ' +
      'Intentá una pregunta más específica.',
    sources: Array.from(sources),
    trace,
  };
}

/** Extracts and joins all text blocks from a message content array. */
function extractText(content: ContentBlock[]): string {
  return content
    .map((b) => b.text ?? '')
    .filter(Boolean)
    .join('\n');
}

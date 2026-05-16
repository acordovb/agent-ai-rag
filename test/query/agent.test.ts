/**
 * Unit tests for agent.ts — ReAct agent loop.
 *
 * Mocks @aws-sdk/client-bedrock-runtime so that Bedrock API calls never leave
 * the process. Also mocks tools.ts so retriever IO is bypassed.
 */

// Mock Bedrock runtime before any imports
jest.mock('@aws-sdk/client-bedrock-runtime', () => {
  const mockSend = jest.fn();
  return {
    BedrockRuntimeClient: jest.fn().mockImplementation(() => ({ send: mockSend })),
    ConverseCommand: jest.fn().mockImplementation((input) => ({ input })),
    __mockSend: mockSend,
  };
});

// Mock tools module
jest.mock('../../lambdas/query/tools', () => ({
  TOOL_CONFIG: { tools: [] },
  executeTool: jest.fn(),
}));

// Mock logger to suppress output during tests
jest.mock('@aws-lambda-powertools/logger', () => ({
  Logger: jest.fn().mockImplementation(() => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    addContext: jest.fn(),
  })),
}));

import { runAgent } from '../../lambdas/query/agent';
import { executeTool } from '../../lambdas/query/tools';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { __mockSend } = require('@aws-sdk/client-bedrock-runtime') as {
  __mockSend: jest.Mock;
};
const mockExecuteTool = executeTool as jest.MockedFunction<typeof executeTool>;

/** Helper: build a minimal Bedrock end_turn response */
function makeEndTurnResponse(text: string) {
  return {
    output: {
      message: {
        role: 'assistant',
        content: [{ text }],
      },
    },
    stopReason: 'end_turn',
  };
}

/** Helper: build a Bedrock tool_use response */
function makeToolUseResponse(
  toolUseId: string,
  name: string,
  input: Record<string, unknown>
) {
  return {
    output: {
      message: {
        role: 'assistant',
        content: [{ toolUse: { toolUseId, name, input } }],
      },
    },
    stopReason: 'tool_use',
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  // Restore MAX_AGENT_ITERATIONS to default
  delete process.env.MAX_AGENT_ITERATIONS;
});

// ── Test: direct end_turn (no tool calls) ─────────────────────────────────────

describe('runAgent — end_turn on first response', () => {
  it('returns the answer text without calling any tool', async () => {
    __mockSend.mockResolvedValueOnce(makeEndTurnResponse('Hello! How can I help?'));

    const result = await runAgent('hola');

    expect(result.answer).toBe('Hello! How can I help?');
    expect(result.sources).toEqual([]);
    expect(result.trace).toEqual([]);
    expect(mockExecuteTool).not.toHaveBeenCalled();
  });
});

// ── Test: tool_use then end_turn ──────────────────────────────────────────────

describe('runAgent — one tool call then end_turn', () => {
  it('calls executeTool once and returns the final answer', async () => {
    const toolResult = {
      chunks: [{ text: 'chunk text', source: 'doc.pdf', chunk_index: 0 }],
      query: 'test query',
    };
    mockExecuteTool.mockResolvedValueOnce(toolResult);

    __mockSend
      .mockResolvedValueOnce(
        makeToolUseResponse('tool-1', 'search_knowledge_base', { query: 'test query' })
      )
      .mockResolvedValueOnce(makeEndTurnResponse('Based on the documents, the answer is X.'));

    const result = await runAgent('What is X?');

    expect(mockExecuteTool).toHaveBeenCalledTimes(1);
    expect(mockExecuteTool).toHaveBeenCalledWith('search_knowledge_base', { query: 'test query' });
    expect(result.answer).toBe('Based on the documents, the answer is X.');
    expect(result.sources).toContain('doc.pdf');
    expect(result.trace).toHaveLength(1);
    expect(result.trace[0].ok).toBe(true);
    expect(result.trace[0].tool).toBe('search_knowledge_base');
  });
});

// ── Test: MAX_ITERATIONS cap ──────────────────────────────────────────────────

describe('runAgent — MAX_ITERATIONS exceeded', () => {
  it('returns fallback message when the loop never gets end_turn', async () => {
    // MAX_ITERATIONS is read at module-load time from env, so we need to
    // control it via the default (6) and provide enough mock responses.
    // We keep it at 6 and mock 6 tool_use responses with distinct inputs.
    mockExecuteTool.mockResolvedValue({ chunks: [], query: 'q' });
    __mockSend
      .mockResolvedValueOnce(makeToolUseResponse('t1', 'search_knowledge_base', { query: 'q1' }))
      .mockResolvedValueOnce(makeToolUseResponse('t2', 'search_knowledge_base', { query: 'q2' }))
      .mockResolvedValueOnce(makeToolUseResponse('t3', 'search_knowledge_base', { query: 'q3' }))
      .mockResolvedValueOnce(makeToolUseResponse('t4', 'search_knowledge_base', { query: 'q4' }))
      .mockResolvedValueOnce(makeToolUseResponse('t5', 'search_knowledge_base', { query: 'q5' }))
      .mockResolvedValueOnce(makeToolUseResponse('t6', 'search_knowledge_base', { query: 'q6' }));

    const result = await runAgent('infinite loop question');

    expect(result.answer).toContain('No pude completar');
    // Exactly MAX_ITERATIONS (6) Bedrock calls should have been made
    expect(__mockSend).toHaveBeenCalledTimes(6);
  });
});

// ── Test: tool error — agent continues ────────────────────────────────────────

describe('runAgent — tool throws error', () => {
  it('records error in trace and continues with final answer', async () => {
    mockExecuteTool.mockRejectedValueOnce(new Error('OpenSearch unreachable'));

    __mockSend
      .mockResolvedValueOnce(
        makeToolUseResponse('tool-err', 'search_knowledge_base', { query: 'failing query' })
      )
      .mockResolvedValueOnce(makeEndTurnResponse('Sorry, there was an issue.'));

    const result = await runAgent('What happened?');

    // Trace records the error
    expect(result.trace).toHaveLength(1);
    expect(result.trace[0].ok).toBe(false);
    expect(result.trace[0].error).toBe('OpenSearch unreachable');

    // Agent did NOT abort — it continued and returned the model's second response
    expect(result.answer).toBe('Sorry, there was an issue.');

    // Two Bedrock calls were made (first returned tool_use, second returned end_turn)
    expect(__mockSend).toHaveBeenCalledTimes(2);
  });
});

// ── Test: loop detection ──────────────────────────────────────────────────────

describe('runAgent — loop detection', () => {
  it('injects hint instead of executing a tool for the 3rd identical call', async () => {
    process.env.MAX_AGENT_ITERATIONS = '6';

    // Same tool + input repeated 4 times — 3rd and 4th should be skipped
    const sameInput = { query: 'repeated query' };
    mockExecuteTool.mockResolvedValue({ chunks: [], query: 'repeated query' });

    __mockSend
      .mockResolvedValueOnce(makeToolUseResponse('t1', 'search_knowledge_base', sameInput))
      .mockResolvedValueOnce(makeToolUseResponse('t2', 'search_knowledge_base', sameInput))
      .mockResolvedValueOnce(makeToolUseResponse('t3', 'search_knowledge_base', sameInput))
      .mockResolvedValueOnce(makeEndTurnResponse('Final answer after loops.'));

    const result = await runAgent('keep searching');

    // executeTool should only have been called twice (3rd call is suppressed)
    expect(mockExecuteTool).toHaveBeenCalledTimes(2);
    expect(result.answer).toBe('Final answer after loops.');
  });
});

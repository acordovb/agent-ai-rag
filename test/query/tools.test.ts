/**
 * Unit tests for tools.ts — executeTool dispatcher.
 *
 * All retriever functions are mocked so these tests focus exclusively on:
 *   - Correct dispatch to the right retriever function
 *   - top_k clamping / defaulting logic
 *   - Error on unknown tool name
 */
import { executeTool } from '../../lambdas/query/tools';

// Mock the entire retriever module
jest.mock('../../lambdas/query/retriever', () => ({
  searchKnowledgeBase: jest.fn(),
  listSources: jest.fn(),
  getMetadata: jest.fn(),
}));

import {
  searchKnowledgeBase,
  listSources,
  getMetadata,
} from '../../lambdas/query/retriever';

const mockSearchKnowledgeBase = searchKnowledgeBase as jest.MockedFunction<typeof searchKnowledgeBase>;
const mockListSources = listSources as jest.MockedFunction<typeof listSources>;
const mockGetMetadata = getMetadata as jest.MockedFunction<typeof getMetadata>;

beforeEach(() => {
  jest.clearAllMocks();
  mockSearchKnowledgeBase.mockResolvedValue({ chunks: [], query: 'x' });
  mockListSources.mockResolvedValue({ sources: [] });
  mockGetMetadata.mockResolvedValue({ source: 'test.pdf', pages: {}, chunks: {} });
});

describe('executeTool — search_knowledge_base', () => {
  it('calls searchKnowledgeBase with default topK=5 when top_k is not provided', async () => {
    await executeTool('search_knowledge_base', { query: 'x' });

    expect(mockSearchKnowledgeBase).toHaveBeenCalledTimes(1);
    expect(mockSearchKnowledgeBase).toHaveBeenCalledWith({
      query: 'x',
      sourceFilter: undefined,
      topK: 5,
    });
  });

  it('caps top_k to 10 when a value greater than 10 is provided', async () => {
    await executeTool('search_knowledge_base', { query: 'x', top_k: 15 });

    expect(mockSearchKnowledgeBase).toHaveBeenCalledWith(
      expect.objectContaining({ topK: 10 })
    );
  });

  it('uses provided top_k when it is within range', async () => {
    await executeTool('search_knowledge_base', { query: 'x', top_k: 3 });

    expect(mockSearchKnowledgeBase).toHaveBeenCalledWith(
      expect.objectContaining({ topK: 3 })
    );
  });

  it('defaults topK to 5 when top_k is an invalid type (string)', async () => {
    await executeTool('search_knowledge_base', { query: 'x', top_k: 'cinco' });

    expect(mockSearchKnowledgeBase).toHaveBeenCalledWith(
      expect.objectContaining({ topK: 5 })
    );
  });

  it('passes source_filter as sourceFilter', async () => {
    await executeTool('search_knowledge_base', {
      query: 'x',
      source_filter: 'manual.pdf',
    });

    expect(mockSearchKnowledgeBase).toHaveBeenCalledWith(
      expect.objectContaining({ sourceFilter: 'manual.pdf' })
    );
  });
});

describe('executeTool — list_available_sources', () => {
  it('calls listSources when tool name is list_available_sources', async () => {
    await executeTool('list_available_sources', {});

    expect(mockListSources).toHaveBeenCalledTimes(1);
  });

  it('does not call searchKnowledgeBase or getMetadata', async () => {
    await executeTool('list_available_sources', {});

    expect(mockSearchKnowledgeBase).not.toHaveBeenCalled();
    expect(mockGetMetadata).not.toHaveBeenCalled();
  });
});

describe('executeTool — get_document_metadata', () => {
  it('calls getMetadata with the provided source', async () => {
    await executeTool('get_document_metadata', { source: 'test.pdf' });

    expect(mockGetMetadata).toHaveBeenCalledTimes(1);
    expect(mockGetMetadata).toHaveBeenCalledWith('test.pdf');
  });

  it('does not call searchKnowledgeBase or listSources', async () => {
    await executeTool('get_document_metadata', { source: 'test.pdf' });

    expect(mockSearchKnowledgeBase).not.toHaveBeenCalled();
    expect(mockListSources).not.toHaveBeenCalled();
  });
});

describe('executeTool — unknown tool', () => {
  it('throws an error for an unrecognised tool name', async () => {
    await expect(executeTool('unknown_tool', {})).rejects.toThrow(
      'Unknown tool: unknown_tool'
    );
  });
});

/**
 * Unit tests for retriever.ts — searchKnowledgeBase, listSources, getMetadata.
 *
 * The OpenSearch client and embed function are both mocked so these tests
 * exercise only the query-building and response-mapping logic.
 */

// Mock the embedder so embed() returns a fixed vector
jest.mock('../../lambdas/ingest/embedder', () => ({
  embed: jest.fn().mockResolvedValue([0.1, 0.2, 0.3]),
}));

// Mock the opensearch client + AwsSigv4Signer before the module is loaded
const mockSearch = jest.fn();
jest.mock('@opensearch-project/opensearch', () => ({
  Client: jest.fn().mockImplementation(() => ({
    search: mockSearch,
  })),
}));

jest.mock('@opensearch-project/opensearch/aws', () => ({
  AwsSigv4Signer: jest.fn().mockReturnValue({}),
}));

jest.mock('@aws-sdk/credential-provider-node', () => ({
  defaultProvider: jest.fn().mockReturnValue(() => Promise.resolve({ accessKeyId: 'test', secretAccessKey: 'test' })),
}));

import { searchKnowledgeBase, listSources, getMetadata } from '../../lambdas/query/retriever';
import { embed } from '../../lambdas/ingest/embedder';

const mockEmbed = embed as jest.MockedFunction<typeof embed>;

beforeEach(() => {
  jest.clearAllMocks();
  mockEmbed.mockResolvedValue([0.1, 0.2, 0.3]);
});

// ── searchKnowledgeBase ───────────────────────────────────────────────────────

describe('searchKnowledgeBase', () => {
  it('returns chunks mapped from opensearch hits', async () => {
    mockSearch.mockResolvedValue({
      body: {
        hits: {
          hits: [
            {
              _source: {
                text: 'Hello world',
                source: 'doc.pdf',
                chunk_index: 0,
                page: 1,
              },
            },
            {
              _source: {
                text: 'Another chunk',
                source: 'doc.pdf',
                chunk_index: 1,
              },
            },
          ],
        },
      },
    });

    const result = await searchKnowledgeBase({ query: 'test' });

    expect(result.query).toBe('test');
    expect(result.chunks).toHaveLength(2);
    expect(result.chunks[0]).toEqual({
      text: 'Hello world',
      source: 'doc.pdf',
      chunk_index: 0,
      page: 1,
    });
    expect(result.chunks[1]).toEqual({
      text: 'Another chunk',
      source: 'doc.pdf',
      chunk_index: 1,
    });
  });

  it('uses knn query without bool wrapper when no sourceFilter', async () => {
    mockSearch.mockResolvedValue({ body: { hits: { hits: [] } } });

    await searchKnowledgeBase({ query: 'test', topK: 5 });

    expect(mockSearch).toHaveBeenCalledTimes(1);
    const callBody = mockSearch.mock.calls[0][0].body;
    expect(callBody.query).toHaveProperty('knn');
    expect(callBody.query).not.toHaveProperty('bool');
  });

  it('uses bool query with filter when sourceFilter is provided', async () => {
    mockSearch.mockResolvedValue({ body: { hits: { hits: [] } } });

    await searchKnowledgeBase({ query: 'test', sourceFilter: 'doc.pdf', topK: 5 });

    const callBody = mockSearch.mock.calls[0][0].body;
    expect(callBody.query).toHaveProperty('bool');
    expect(callBody.query.bool.must[0]).toHaveProperty('knn');
    expect(callBody.query.bool.filter[0]).toEqual({ term: { source: 'doc.pdf' } });
  });

  it('clamps topK to max 10', async () => {
    mockSearch.mockResolvedValue({ body: { hits: { hits: [] } } });

    await searchKnowledgeBase({ query: 'test', topK: 99 });

    const callBody = mockSearch.mock.calls[0][0].body;
    expect(callBody.size).toBe(10);
  });

  it('returns empty chunks array when there are no hits', async () => {
    mockSearch.mockResolvedValue({ body: { hits: { hits: [] } } });

    const result = await searchKnowledgeBase({ query: 'no results' });

    expect(result.chunks).toEqual([]);
  });
});

// ── listSources ───────────────────────────────────────────────────────────────

describe('listSources', () => {
  it('returns sources mapped from aggregation buckets', async () => {
    mockSearch.mockResolvedValue({
      body: {
        aggregations: {
          sources: {
            buckets: [
              { key: 'manual.pdf', doc_count: 47 },
              { key: 'report.md', doc_count: 12 },
            ],
          },
        },
      },
    });

    const result = await listSources();

    expect(result.sources).toHaveLength(2);
    expect(result.sources[0]).toEqual({ source: 'manual.pdf', chunk_count: 47 });
    expect(result.sources[1]).toEqual({ source: 'report.md', chunk_count: 12 });
  });

  it('returns empty sources array when there are no buckets', async () => {
    mockSearch.mockResolvedValue({
      body: { aggregations: { sources: { buckets: [] } } },
    });

    const result = await listSources();

    expect(result.sources).toEqual([]);
  });

  it('uses size:0 to avoid returning document hits', async () => {
    mockSearch.mockResolvedValue({
      body: { aggregations: { sources: { buckets: [] } } },
    });

    await listSources();

    const callBody = mockSearch.mock.calls[0][0].body;
    expect(callBody.size).toBe(0);
  });
});

// ── getMetadata ───────────────────────────────────────────────────────────────

describe('getMetadata', () => {
  it('returns source plus pages and chunks aggregation data', async () => {
    const pagesAgg = { count: 10, min: 1, max: 30, avg: 15, sum: 150 };
    const chunksAgg = { value: 47 };

    mockSearch.mockResolvedValue({
      body: {
        aggregations: {
          pages: pagesAgg,
          chunks: chunksAgg,
        },
      },
    });

    const result = await getMetadata('doc.pdf');

    expect(result.source).toBe('doc.pdf');
    expect(result.pages).toEqual(pagesAgg);
    expect(result.chunks).toEqual(chunksAgg);
  });

  it('uses a term filter on the source field', async () => {
    mockSearch.mockResolvedValue({
      body: { aggregations: { pages: {}, chunks: {} } },
    });

    await getMetadata('manual.pdf');

    const callBody = mockSearch.mock.calls[0][0].body;
    expect(callBody.query).toEqual({ term: { source: 'manual.pdf' } });
  });
});

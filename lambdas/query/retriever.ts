/**
 * OpenSearch retriever for the agentic RAG query pipeline.
 *
 * Exports three functions used by tools.ts as tool implementations:
 *   - searchKnowledgeBase: semantic kNN search with optional source filter and configurable top_k
 *   - listSources: terms aggregation returning all indexed source filenames
 *   - getMetadata: per-source aggregation for chunk count and page range
 *
 * The opensearch client is created once at module load and reused across
 * warm Lambda invocations (connection pooling via keep-alive).
 */
import { Client } from '@opensearch-project/opensearch';
import { AwsSigv4Signer } from '@opensearch-project/opensearch/aws';
import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { embed } from '../ingest/embedder';

/** A search result returned by OpenSearch kNN query. */
export interface SearchResult {
  /** Raw text of the chunk. */
  text: string;
  /** S3 key / filename of the source document. */
  source: string;
  /** Zero-based chunk index within the document. */
  chunk_index: number;
  /** Optional page number (1-based) for PDF documents. */
  page?: number;
}

const INDEX = process.env.OPENSEARCH_INDEX ?? 'rag-docs';

const client = new Client({
  ...AwsSigv4Signer({
    region: process.env.AWS_REGION ?? 'us-east-1',
    service: 'aoss',
    getCredentials: () => {
      const credentialsProvider = defaultProvider();
      return credentialsProvider();
    },
  }),
  node: process.env.OPENSEARCH_ENDPOINT ?? 'http://localhost:9200',
  ssl: {
    rejectUnauthorized: true,
  },
});

/**
 * Performs a semantic (kNN) search over the indexed documents.
 *
 * When `sourceFilter` is provided the query becomes a bool/must+filter so that
 * OpenSearch first gathers `topK * 2` kNN candidates and then filters them down
 * to only chunks belonging to the specified source file.
 *
 * @param params.query        - Natural-language search query (will be embedded).
 * @param params.sourceFilter - Optional filename to restrict the search to.
 * @param params.topK         - Number of results to return (max 10, default 5).
 * @returns Object containing the matched chunks and the original query string.
 */
export async function searchKnowledgeBase(params: {
  query: string;
  sourceFilter?: string;
  topK?: number;
}): Promise<{ chunks: SearchResult[]; query: string }> {
  const topK = Math.min(params.topK ?? 5, 10);
  const vector = await embed(params.query);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let queryBody: Record<string, any>;

  if (params.sourceFilter) {
    queryBody = {
      bool: {
        must: [{ knn: { vector: { vector, k: topK * 2 } } }],
        filter: [{ term: { source: params.sourceFilter } }],
      },
    };
  } else {
    queryBody = {
      knn: { vector: { vector, k: topK } },
    };
  }

  const result = await client.search({
    index: INDEX,
    body: {
      size: topK,
      query: queryBody,
      _source: { excludes: ['vector'] },
    },
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const hits = ((result.body as any).hits?.hits ?? []) as Array<{ _source: Record<string, unknown> }>;

  const chunks: SearchResult[] = hits.map((h) => ({
    text: (h._source.text as string) ?? '',
    source: (h._source.source as string) ?? '',
    chunk_index: (h._source.chunk_index as number) ?? 0,
    ...(h._source.page !== undefined ? { page: h._source.page as number } : {}),
  }));

  return { chunks, query: params.query };
}

/**
 * Returns a list of all source files currently indexed, with their chunk counts.
 *
 * Uses a terms aggregation (size 200) so up to 200 distinct source files are
 * returned. Extend `size` if the knowledge base grows beyond that.
 *
 * @returns Object with a `sources` array of `{ source, chunk_count }` entries.
 */
export async function listSources(): Promise<{
  sources: Array<{ source: string; chunk_count: number }>;
}> {
  const result = await client.search({
    index: INDEX,
    body: {
      size: 0,
      aggs: {
        sources: { terms: { field: 'source', size: 200 } },
      },
    },
  });

  type Bucket = { key: string; doc_count: number };
  const buckets = (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ((result.body as any).aggregations?.sources?.buckets ?? []) as Bucket[]
  );

  return {
    sources: buckets.map((b) => ({ source: b.key, chunk_count: b.doc_count })),
  };
}

/**
 * Returns lightweight metadata for a specific source file.
 *
 * Executes a filter query + stats aggregation on the `page` field and a
 * value_count aggregation on `chunk_index` to report the number of chunks
 * and the page range without fetching any document content.
 *
 * @param source - Exact filename as stored in the `source` field (e.g. "manual.pdf").
 * @returns Object with `source` string plus raw aggregation objects `pages` and `chunks`.
 */
export async function getMetadata(source: string): Promise<{
  source: string;
  pages: unknown;
  chunks: unknown;
}> {
  const result = await client.search({
    index: INDEX,
    body: {
      size: 0,
      query: { term: { source } },
      aggs: {
        pages: { stats: { field: 'page' } },
        chunks: { value_count: { field: 'chunk_index' } },
      },
    },
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const aggs = ((result.body as any).aggregations ?? {}) as Record<string, unknown>;

  return {
    source,
    pages: aggs.pages,
    chunks: aggs.chunks,
  };
}

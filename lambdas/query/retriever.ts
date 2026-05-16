/**
 * OpenSearch retriever for the RAG query pipeline.
 *
 * Performs k-nearest-neighbour (kNN) search on the vector index to find
 * the most semantically similar document chunks for a given question embedding.
 */
import { Client } from '@opensearch-project/opensearch';
import { AwsSigv4Signer } from '@opensearch-project/opensearch/aws';
import { defaultProvider } from '@aws-sdk/credential-provider-node';

/** A search result returned by OpenSearch kNN query. */
export interface SearchResult {
  /** Raw text of the chunk. */
  text: string;
  /** S3 key of the source document. */
  source: string;
  /** Zero-based chunk index within the document. */
  chunk_index: number;
  /** Optional page number (1-based) for PDF documents. */
  page?: number;
  /** OpenSearch relevance score. */
  score?: number;
}

/**
 * Creates an OpenSearch client authenticated against Amazon OpenSearch Serverless
 * using AWS SigV4 signing.
 *
 * @param endpoint - The AOSS collection endpoint (https://...).
 * @returns Configured OpenSearch client.
 */
export function createOpenSearchClient(endpoint: string): Client {
  return new Client({
    ...AwsSigv4Signer({
      region: process.env.AWS_REGION ?? 'us-east-1',
      service: 'aoss',
      getCredentials: () => {
        const credentialsProvider = defaultProvider();
        return credentialsProvider();
      },
    }),
    node: endpoint,
    ssl: {
      rejectUnauthorized: true,
    },
  });
}

/**
 * Retrieves the top-K most relevant document chunks from OpenSearch
 * using approximate nearest-neighbour (ANN) vector search.
 *
 * @param client       - Configured OpenSearch client.
 * @param indexName    - Name of the OpenSearch index to search.
 * @param questionVector - Dense embedding vector of the user's question.
 * @param topK         - Number of results to return.
 * @returns Array of SearchResult objects ordered by relevance (highest first).
 */
export async function retrieve(
  client: Client,
  indexName: string,
  questionVector: number[],
  topK: number
): Promise<SearchResult[]> {
  const response = await client.search({
    index: indexName,
    body: {
      size: topK,
      query: {
        knn: {
          vector: {
            vector: questionVector,
            k: topK,
          },
        },
      },
      // Only return the fields we need (exclude the large vector field)
      _source: {
        excludes: ['vector'],
      },
    },
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const hits = (response.body as any).hits?.hits ?? [];

  return hits.map(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (hit: any): SearchResult => ({
      text: hit._source?.text ?? '',
      source: hit._source?.source ?? '',
      chunk_index: hit._source?.chunk_index ?? 0,
      page: hit._source?.page,
      score: hit._score,
    })
  );
}

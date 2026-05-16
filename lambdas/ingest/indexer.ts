/**
 * OpenSearch Serverless indexer for the RAG ingestion pipeline.
 *
 * Provides functions to:
 * - Create the knn_vector index with the correct mapping (idempotent).
 * - Index individual document chunks.
 *
 * Uses AWS SigV4 signing via @opensearch-project/opensearch and
 * @aws-sdk/credential-provider-node for authentication with AOSS.
 */
import { Client } from '@opensearch-project/opensearch';
import { AwsSigv4Signer } from '@opensearch-project/opensearch/aws';
import { defaultProvider } from '@aws-sdk/credential-provider-node';

/** Document to be indexed into OpenSearch. */
export interface IndexDocument {
  /** Dense vector embedding for similarity search. */
  vector: number[];
  /** Raw text of the chunk. */
  text: string;
  /** S3 key of the source document (e.g., "docs/manual.pdf"). */
  source: string;
  /** Zero-based chunk index within the document. */
  chunk_index: number;
  /** Optional page number (1-based) for PDF documents. */
  page?: number;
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
    // Disable SSL certificate verification for local testing;
    // AOSS uses a valid certificate in production.
    ssl: {
      rejectUnauthorized: true,
    },
  });
}

/**
 * Creates the knn_vector index if it does not already exist.
 * This operation is idempotent: a 400 "resource_already_exists_exception"
 * is silently ignored.
 *
 * Index mapping:
 * - vector:      knn_vector, 1024 dimensions, faiss HNSW, cosine similarity
 * - text:        full-text searchable
 * - source:      keyword (exact match for filtering)
 * - chunk_index: integer
 * - page:        integer
 *
 * @param client    - OpenSearch client.
 * @param indexName - Name of the index to create.
 */
export async function createIndex(client: Client, indexName: string): Promise<void> {
  try {
    await client.indices.create({
      index: indexName,
      body: {
        settings: {
          'index.knn': true,
        },
        mappings: {
          properties: {
            vector: {
              type: 'knn_vector',
              dimension: 1024,
              method: {
                name: 'hnsw',
                engine: 'faiss',
                space_type: 'cosinesimil',
                parameters: {
                  m: 16,
                  ef_construction: 512,
                },
              },
            },
            text: {
              type: 'text',
              analyzer: 'standard',
            },
            source: {
              type: 'keyword',
            },
            chunk_index: {
              type: 'integer',
            },
            page: {
              type: 'integer',
            },
          },
        },
      },
    });
  } catch (error: unknown) {
    // 400 means the index already exists — this is expected on warm starts
    const err = error as { statusCode?: number; body?: { error?: { type?: string } } };
    if (
      err?.statusCode === 400 &&
      err?.body?.error?.type === 'resource_already_exists_exception'
    ) {
      // Index already exists, nothing to do
      return;
    }
    // Re-throw unexpected errors
    throw error;
  }
}

/**
 * Indexes a single document chunk into OpenSearch.
 *
 * @param client    - OpenSearch client.
 * @param indexName - Target index name.
 * @param doc       - The document to index.
 */
export async function indexDocument(
  client: Client,
  indexName: string,
  doc: IndexDocument
): Promise<void> {
  await client.index({
    index: indexName,
    body: {
      vector: doc.vector,
      text: doc.text,
      source: doc.source,
      chunk_index: doc.chunk_index,
      ...(doc.page !== undefined ? { page: doc.page } : {}),
    },
    refresh: false, // Async refresh for throughput; AOSS handles this
  });
}

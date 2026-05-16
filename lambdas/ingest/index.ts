/**
 * RAG Ingest Lambda Handler
 *
 * Triggered by S3 ObjectCreated events for .md and .pdf files.
 * For each uploaded document:
 *   1. Downloads the file from S3.
 *   2. Parses it (markdown or PDF).
 *   3. Splits into overlapping text chunks.
 *   4. Generates a vector embedding for each chunk via Amazon Bedrock.
 *   5. Indexes the chunk + embedding into OpenSearch Serverless.
 */
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { Logger } from '@aws-lambda-powertools/logger';
import type { S3Event, S3EventRecord, Context } from 'aws-lambda';
import { Readable } from 'stream';

import { parseMarkdown } from './parsers/markdown';
import { parsePdf } from './parsers/pdf';
import { chunkText, Chunk } from './chunker';
import { embed } from './embedder';
import { createOpenSearchClient, createIndex, indexDocument } from './indexer';

const logger = new Logger({ serviceName: 'rag-ingest' });
const s3Client = new S3Client({ region: process.env.AWS_REGION ?? 'us-east-1' });

// Environment variables (validated at startup)
const OPENSEARCH_ENDPOINT = requireEnv('OPENSEARCH_ENDPOINT');
const OPENSEARCH_INDEX = process.env.OPENSEARCH_INDEX ?? 'rag-docs';
const CHUNK_SIZE = parseInt(process.env.CHUNK_SIZE ?? '800', 10);
const CHUNK_OVERLAP = parseInt(process.env.CHUNK_OVERLAP ?? '100', 10);

// Create the OpenSearch client once (reused across warm invocations)
const opensearchClient = createOpenSearchClient(OPENSEARCH_ENDPOINT);

// Track whether the index has been created this execution context
let indexEnsured = false;

/**
 * Main Lambda handler.
 *
 * @param event   - S3 trigger event with one or more records.
 * @param context - Lambda execution context.
 */
export async function handler(event: S3Event, context: Context): Promise<void> {
  logger.addContext(context);
  logger.info('Ingest handler invoked', {
    recordCount: event.Records.length,
    chunkSize: CHUNK_SIZE,
    chunkOverlap: CHUNK_OVERLAP,
    index: OPENSEARCH_INDEX,
  });

  // Ensure the OpenSearch index exists (idempotent)
  if (!indexEnsured) {
    try {
      await createIndex(opensearchClient, OPENSEARCH_INDEX);
      logger.info('OpenSearch index ready', { index: OPENSEARCH_INDEX });
      indexEnsured = true;
    } catch (error) {
      logger.error('Failed to create/verify OpenSearch index', { error });
      throw error;
    }
  }

  // Process each S3 record sequentially to avoid throttling Bedrock
  for (const record of event.Records) {
    await processRecord(record);
  }
}

/**
 * Processes a single S3 event record.
 *
 * @param record - A single S3 event record.
 */
async function processRecord(record: S3EventRecord): Promise<void> {
  const bucket = record.s3.bucket.name;
  // S3 keys in events are URL-encoded
  const key = decodeURIComponent(record.s3.object.key.replace(/\+/g, ' '));
  const ext = key.toLowerCase().split('.').pop() ?? '';

  logger.info('Processing S3 object', { bucket, key, extension: ext });

  // Download the file from S3
  let buffer: Buffer;
  try {
    buffer = await downloadS3Object(bucket, key);
    logger.info('Downloaded S3 object', { bucket, key, sizeBytes: buffer.length });
  } catch (error) {
    logger.error('Failed to download S3 object', { bucket, key, error });
    throw error;
  }

  // Parse the document based on file extension
  let text: string;
  try {
    if (ext === 'md') {
      text = parseMarkdown(buffer);
      logger.info('Parsed markdown document', { key, charCount: text.length });
    } else if (ext === 'pdf') {
      const { text: pdfText, numPages } = await parsePdf(buffer);
      text = pdfText;
      logger.info('Parsed PDF document', { key, charCount: text.length, numPages });
    } else {
      logger.warn('Unsupported file extension, skipping', { key, ext });
      return;
    }
  } catch (error) {
    logger.error('Failed to parse document', { key, error });
    throw error;
  }

  // Split into chunks
  const chunks = chunkText(text, CHUNK_SIZE, CHUNK_OVERLAP);
  logger.info('Chunked document', { key, chunkCount: chunks.length });

  if (chunks.length === 0) {
    logger.warn('Document produced zero chunks, skipping indexing', { key });
    return;
  }

  // Embed and index each chunk
  let indexed = 0;
  let failed = 0;

  for (const chunk of chunks) {
    try {
      await embedAndIndex(chunk, key);
      indexed++;
    } catch (error) {
      logger.error('Failed to embed/index chunk', {
        key,
        chunkIndex: chunk.chunkIndex,
        error,
      });
      failed++;
      // Continue processing remaining chunks instead of aborting entirely
    }
  }

  logger.info('Finished indexing document', {
    key,
    totalChunks: chunks.length,
    indexed,
    failed,
  });

  if (failed > 0) {
    throw new Error(
      `Indexing completed with ${failed} failed chunk(s) out of ${chunks.length} for key: ${key}`
    );
  }
}

/**
 * Embeds a single chunk and writes it to OpenSearch.
 *
 * @param chunk  - The text chunk with metadata.
 * @param source - The S3 key of the source document.
 */
async function embedAndIndex(chunk: Chunk, source: string): Promise<void> {
  const vector = await embed(chunk.text);

  await indexDocument(opensearchClient, OPENSEARCH_INDEX, {
    vector,
    text: chunk.text,
    source,
    chunk_index: chunk.chunkIndex,
    ...(chunk.page !== undefined ? { page: chunk.page } : {}),
  });
}

/**
 * Downloads an S3 object and returns its content as a Buffer.
 *
 * @param bucket - The S3 bucket name.
 * @param key    - The S3 object key.
 * @returns The object content as a Buffer.
 */
async function downloadS3Object(bucket: string, key: string): Promise<Buffer> {
  const response = await s3Client.send(
    new GetObjectCommand({ Bucket: bucket, Key: key })
  );

  if (!response.Body) {
    throw new Error(`Empty body for s3://${bucket}/${key}`);
  }

  // response.Body is a Readable stream in Node.js Lambda
  return streamToBuffer(response.Body as Readable);
}

/**
 * Converts a Readable stream to a Buffer.
 *
 * @param stream - The readable stream to consume.
 * @returns The full stream content as a Buffer.
 */
function streamToBuffer(stream: Readable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer) => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

/**
 * Returns the value of a required environment variable.
 * Throws at module load time if the variable is missing.
 *
 * @param name - Environment variable name.
 * @returns The variable's value.
 */
function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Required environment variable "${name}" is not set`);
  }
  return value;
}

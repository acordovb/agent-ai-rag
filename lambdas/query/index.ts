/**
 * RAG Query Lambda Handler
 *
 * Handles HTTP POST /query requests from API Gateway.
 * For each query:
 *   1. Parses the request body for the user's question.
 *   2. Embeds the question using Amazon Bedrock.
 *   3. Retrieves the top-K most relevant chunks from OpenSearch.
 *   4. Generates an answer using Claude via Amazon Bedrock.
 *   5. Returns the answer and source citations.
 */
import { Logger } from '@aws-lambda-powertools/logger';
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2, Context } from 'aws-lambda';

import { embed } from '../ingest/embedder';
import { createOpenSearchClient, retrieve, SearchResult } from './retriever';
import { generate } from './generator';

const logger = new Logger({ serviceName: 'rag-query' });

// Environment variables (validated at startup)
const OPENSEARCH_ENDPOINT = requireEnv('OPENSEARCH_ENDPOINT');
const OPENSEARCH_INDEX = process.env.OPENSEARCH_INDEX ?? 'rag-docs';
const TOP_K = parseInt(process.env.TOP_K ?? '5', 10);

// Create the OpenSearch client once (reused across warm invocations)
const opensearchClient = createOpenSearchClient(OPENSEARCH_ENDPOINT);

// ── Request / Response types ─────────────────────────────────────────────────

interface QueryRequest {
  /** The user's question in natural language. */
  question: string;
  /** Optional session ID for future conversation history support. */
  sessionId?: string;
}

interface SourceCitation {
  /** S3 key of the source document. */
  source: string;
  /** Page number (1-based) for PDF documents, if available. */
  page?: number;
}

interface QueryResponse {
  /** The generated answer. */
  answer: string;
  /** List of source documents that contributed to the answer. */
  sources: SourceCitation[];
  /** Echoed session ID if provided. */
  sessionId?: string;
}

/**
 * Main Lambda handler.
 *
 * @param event   - HTTP API Gateway v2 proxy event.
 * @param context - Lambda execution context.
 * @returns HTTP response with answer and sources.
 */
export async function handler(
  event: APIGatewayProxyEventV2,
  context: Context
): Promise<APIGatewayProxyResultV2> {
  logger.addContext(context);
  logger.info('Query handler invoked', {
    method: event.requestContext.http.method,
    path: event.rawPath,
  });

  // Handle CORS preflight
  if (event.requestContext.http.method === 'OPTIONS') {
    return corsResponse(200, '');
  }

  // Parse and validate request body
  let queryRequest: QueryRequest;
  try {
    queryRequest = parseRequest(event);
  } catch (error) {
    logger.warn('Invalid request body', { error });
    return errorResponse(400, 'Invalid request: body must be JSON with a "question" string field.');
  }

  const { question, sessionId } = queryRequest;
  logger.info('Processing query', { question: question.slice(0, 100), sessionId });

  try {
    // Step 1: Embed the question
    logger.debug('Embedding question');
    const questionVector = await embed(question);
    logger.debug('Question embedded', { dimensions: questionVector.length });

    // Step 2: Retrieve relevant chunks
    logger.debug('Retrieving chunks from OpenSearch', { topK: TOP_K });
    const chunks: SearchResult[] = await retrieve(
      opensearchClient,
      OPENSEARCH_INDEX,
      questionVector,
      TOP_K
    );
    logger.info('Retrieved chunks', { count: chunks.length });

    // Step 3: Generate answer using Claude
    logger.debug('Generating answer with Claude');
    const answer = await generate(question, chunks);
    logger.info('Answer generated', { answerLength: answer.length });

    // Build source citations (deduplicate by source+page)
    const sources = deduplicateSources(
      chunks.map((c) => ({
        source: c.source,
        ...(c.page !== undefined ? { page: c.page } : {}),
      }))
    );

    const responseBody: QueryResponse = {
      answer,
      sources,
      ...(sessionId ? { sessionId } : {}),
    };

    logger.info('Query completed successfully', {
      sourceCount: sources.length,
      sessionId,
    });

    return corsResponse(200, JSON.stringify(responseBody));
  } catch (error) {
    logger.error('Failed to process query', { question: question.slice(0, 100), error });
    return errorResponse(
      500,
      'Internal server error. Please check CloudWatch logs for details.'
    );
  }
}

/**
 * Parses and validates the incoming HTTP request body.
 *
 * @param event - API Gateway proxy event.
 * @returns Validated QueryRequest object.
 * @throws Error if the body is missing, not valid JSON, or missing required fields.
 */
function parseRequest(event: APIGatewayProxyEventV2): QueryRequest {
  if (!event.body) {
    throw new Error('Request body is empty');
  }

  const body = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf-8')
    : event.body;

  const parsed = JSON.parse(body) as Partial<QueryRequest>;

  if (!parsed.question || typeof parsed.question !== 'string') {
    throw new Error('"question" field is required and must be a string');
  }

  const question = parsed.question.trim();
  if (question.length === 0) {
    throw new Error('"question" field must not be empty');
  }

  if (question.length > 2000) {
    throw new Error('"question" field must not exceed 2000 characters');
  }

  return {
    question,
    sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : undefined,
  };
}

/**
 * Removes duplicate source+page combinations from a list of citations.
 *
 * @param sources - Raw list of source citations (may contain duplicates).
 * @returns Deduplicated list.
 */
function deduplicateSources(sources: SourceCitation[]): SourceCitation[] {
  const seen = new Set<string>();
  return sources.filter((s) => {
    const key = `${s.source}::${s.page ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Builds a CORS-enabled HTTP response.
 *
 * @param statusCode - HTTP status code.
 * @param body       - Response body string.
 * @returns API Gateway proxy result with CORS headers.
 */
function corsResponse(statusCode: number, body: string): APIGatewayProxyResultV2 {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-Session-Id',
      'Access-Control-Allow-Methods': 'POST,OPTIONS',
    },
    body,
  };
}

/**
 * Builds a CORS-enabled error response.
 *
 * @param statusCode - HTTP status code.
 * @param message    - Human-readable error message.
 * @returns API Gateway proxy result.
 */
function errorResponse(statusCode: number, message: string): APIGatewayProxyResultV2 {
  return corsResponse(statusCode, JSON.stringify({ error: message }));
}

/**
 * Returns the value of a required environment variable.
 *
 * @param name - Environment variable name.
 * @returns The variable's value.
 * @throws Error at module load time if the variable is missing.
 */
function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Required environment variable "${name}" is not set`);
  }
  return value;
}

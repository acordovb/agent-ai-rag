/**
 * Bedrock embedder for the RAG ingestion pipeline.
 *
 * Uses Amazon Bedrock's InvokeModel API to generate dense vector embeddings
 * for text chunks. Supports amazon.titan-embed-text-v2:0 (default) and
 * other Bedrock embedding models.
 */
import {
  BedrockRuntimeClient,
  InvokeModelCommand,
} from '@aws-sdk/client-bedrock-runtime';

// Reuse the client across Lambda invocations (connection pooling)
const bedrockClient = new BedrockRuntimeClient({
  region: process.env.AWS_REGION ?? 'us-east-1',
});

/** The model ID to use for embeddings. */
const EMBEDDING_MODEL_ID =
  process.env.EMBEDDING_MODEL_ID ?? 'amazon.titan-embed-text-v2:0';

/**
 * Generates a dense vector embedding for the given text using Amazon Bedrock.
 *
 * @param text - The input text to embed (should be < 8192 tokens for Titan v2).
 * @returns A numeric array representing the embedding vector (1024 dimensions for Titan v2).
 * @throws Error if the Bedrock call fails or the response is malformed.
 */
export async function embed(text: string): Promise<number[]> {
  if (!text || text.trim().length === 0) {
    throw new Error('embed() received empty text');
  }

  const requestBody = buildEmbedRequestBody(text, EMBEDDING_MODEL_ID);

  const command = new InvokeModelCommand({
    modelId: EMBEDDING_MODEL_ID,
    contentType: 'application/json',
    accept: 'application/json',
    body: JSON.stringify(requestBody),
  });

  const response = await bedrockClient.send(command);

  // Decode the response body (Uint8Array → string → JSON)
  const responseText = new TextDecoder().decode(response.body);
  const payload = JSON.parse(responseText) as BedrockEmbeddingResponse;

  if (!payload.embedding || !Array.isArray(payload.embedding)) {
    throw new Error(
      `Unexpected embedding response format from ${EMBEDDING_MODEL_ID}: ${responseText.slice(0, 200)}`
    );
  }

  return payload.embedding;
}

/**
 * Builds the request body appropriate for the given embedding model.
 *
 * @param text    - The text to embed.
 * @param modelId - The Bedrock model ID.
 * @returns The JSON-serializable request body.
 */
function buildEmbedRequestBody(
  text: string,
  modelId: string
): TitanEmbedRequest | CohereEmbedRequest {
  if (modelId.startsWith('amazon.titan-embed')) {
    return {
      inputText: text,
      dimensions: 1024,
      normalize: true,
    } satisfies TitanEmbedRequest;
  }

  if (modelId.startsWith('cohere.embed')) {
    return {
      texts: [text],
      input_type: 'search_document',
      truncate: 'END',
    } satisfies CohereEmbedRequest;
  }

  // Fallback: assume Titan-compatible format
  return {
    inputText: text,
    dimensions: 1024,
    normalize: true,
  } satisfies TitanEmbedRequest;
}

// ── Type definitions for Bedrock embedding request/response bodies ────────────

interface TitanEmbedRequest {
  inputText: string;
  dimensions: number;
  normalize: boolean;
}

interface CohereEmbedRequest {
  texts: string[];
  input_type: 'search_document' | 'search_query';
  truncate: 'NONE' | 'START' | 'END';
}

interface BedrockEmbeddingResponse {
  embedding: number[];
  inputTextTokenCount?: number;
}

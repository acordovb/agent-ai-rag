/**
 * RAG Query Lambda Handler — Agentic Level 1
 *
 * Handles HTTP POST /query requests from API Gateway HTTP API v2.
 * Delegates all RAG logic to runAgent() which implements a ReAct loop
 * over the Bedrock Converse API with tool use.
 *
 * Environment variables:
 *   INCLUDE_TRACE  - Set to "true" to include the agent tool-call trace in
 *                    the HTTP response (useful for debugging; disable in prod).
 *   MAX_AGENT_ITERATIONS - Max ReAct iterations (default 6, see agent.ts).
 */
import { Logger } from '@aws-lambda-powertools/logger';
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2, Context } from 'aws-lambda';
import { runAgent } from './agent';

const logger = new Logger({ serviceName: 'rag-query' });

const INCLUDE_TRACE = process.env.INCLUDE_TRACE === 'true';

/**
 * Main Lambda handler.
 *
 * @param event   - HTTP API Gateway v2 proxy event.
 * @param context - Lambda execution context.
 * @returns HTTP response with answer, sources, and optionally trace.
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

  // Parse body
  let body: Record<string, unknown>;
  try {
    const rawBody = event.isBase64Encoded
      ? Buffer.from(event.body ?? '', 'base64').toString('utf-8')
      : (event.body ?? '{}');
    body = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    logger.warn('Invalid JSON in request body');
    return errorResponse(400, 'Invalid request: body must be valid JSON.');
  }

  // Validate question
  const question = body.question;
  if (typeof question !== 'string' || question.trim().length === 0) {
    return errorResponse(400, 'Missing or empty "question" field.');
  }
  if (question.length > 2000) {
    return errorResponse(400, 'Question too long (max 2000 chars).');
  }

  logger.info('Processing query', { question: question.slice(0, 100) });

  try {
    const result = await runAgent(question);

    logger.info('Query completed successfully', {
      answerLength: result.answer.length,
      sourceCount: result.sources.length,
      traceLength: result.trace.length,
    });

    return corsResponse(
      200,
      JSON.stringify({
        answer: result.answer,
        sources: result.sources,
        ...(INCLUDE_TRACE ? { trace: result.trace } : {}),
      })
    );
  } catch (err) {
    logger.error('handler_error', { error: err });
    return errorResponse(500, 'Internal error. Check logs.');
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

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

function errorResponse(statusCode: number, message: string): APIGatewayProxyResultV2 {
  return corsResponse(statusCode, JSON.stringify({ error: message }));
}

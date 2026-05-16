# RAG Chatbot on AWS

A production-ready Retrieval-Augmented Generation (RAG) system built on AWS using CDK with TypeScript. Upload documents (Markdown and PDF), ask questions in natural language, and get grounded answers with source citations — powered by Amazon Bedrock and OpenSearch Serverless.

## Architecture

### Query flow — Agentic RAG (Level 1)

```
┌─────────────────┐
│  Usuario / App  │
└────────┬────────┘
         │ POST /query  {"question": "..."}
         ▼
┌─────────────────────┐
│   API Gateway HTTP  │
└────────┬────────────┘
         │
         ▼
┌─────────────────────────────────────────────────────────┐
│  Lambda: Query — ReAct Agent loop                       │
│                                                         │
│  for i in 0..MAX_ITERATIONS (default 6):               │
│    ┌──────────────────────────────────────────────────┐ │
│    │  Bedrock Converse API — amazon.nova-pro-v1:0    │ │
│    │  tools: search_knowledge_base,                  │ │
│    │         list_available_sources,                 │ │
│    │         get_document_metadata                   │ │
│    └──────────────┬───────────────────────────────────┘ │
│                   │ stopReason                           │
│         ┌─────────┴──────────┐                          │
│      end_turn           tool_use                        │
│         │                    │                          │
│    return answer      execute tool(s) ──▶ OpenSearch    │
│                              │            Serverless    │
│                        push results                     │
│                        next iteration                   │
└────────────────────┬────────────────────────────────────┘
         │ {"answer": "...", "sources": [...], "trace"?: [...]}
         ▼
      Usuario

─── Ingestion flow (triggered by S3 upload) ───────────

┌─────────────────┐
│  S3: documents  │  (.md, .pdf)
└────────┬────────┘
         │ S3 ObjectCreated event
         ▼
┌─────────────────────┐
│  Lambda: Ingest     │── parse ──▶ markdown / pdf parser
│                     │── chunk ──▶ recursive character splitter
└────────┬────────────┘── embed ──▶ Bedrock Titan Text Embeddings v2
         │
         ▼
┌─────────────────────┐
│  OpenSearch         │  index {vector, text, source, page}
│  Serverless         │
└─────────────────────┘
```

## AWS Services Used

| Service | Purpose |
|---------|---------|
| **S3** | Stores source documents (Markdown, PDFs) |
| **Lambda (Ingest)** | Parses, chunks, embeds, and indexes documents |
| **Lambda (Query)** | ReAct agent loop: decides when/what to search, generates answer |
| **Amazon Bedrock** | Embeddings: `amazon.titan-embed-text-v2:0`; Generation: `amazon.nova-pro-v1:0` |
| **OpenSearch Serverless** | Vector database (VECTORSEARCH collection) |
| **HTTP API Gateway** | Public endpoint for POST /query requests |
| **CloudWatch** | Structured JSON logs from both Lambdas |
| **IAM** | Least-privilege roles for Bedrock and OpenSearch access |

## Prerequisites

1. **AWS CLI** configured with appropriate credentials:

   ```bash
   aws configure
   # or use AWS SSO: aws sso login --profile your-profile
   ```

2. **Node.js 20+** and **npm**:

   ```bash
   node --version  # v20.x or higher
   npm --version
   ```

3. **AWS CDK v2** installed globally:

   ```bash
   npm install -g aws-cdk
   cdk --version  # 2.x.x
   ```

4. **CDK bootstrapped** in your target account/region (one-time setup):

   ```bash
   cdk bootstrap aws://YOUR_ACCOUNT_ID/YOUR_REGION
   # Example:
   cdk bootstrap aws://123456789012/us-east-1
   ```

5. **Amazon Bedrock model access enabled** (one-time per account/region):
   - Go to AWS Console → Amazon Bedrock → Model access
   - Enable: **Amazon Titan Text Embeddings V2** (`amazon.titan-embed-text-v2:0`)
   - Enable: **Amazon Nova Pro** (`amazon.nova-pro-v1:0`)
   - Both are available by default — no Marketplace subscription or use-case form required

## Installation

```bash
cd rag-cdk
npm install
```

## Deploy

```bash
# Deploy all stacks
cdk deploy --all

# Or deploy step by step
cdk deploy RagCdkStack/StorageStack
cdk deploy RagCdkStack/VectorStoreStack
cdk deploy RagCdkStack/IngestStack
cdk deploy RagCdkStack/QueryStack
```

The first full deployment takes 10-15 minutes (OpenSearch Serverless collection creation is slow).

After deployment, note the outputs:

```
RagCdkStack.DocumentsBucketName = rag-documents-123456789012-us-east-1
RagCdkStack.QueryApiUrl         = https://xxxx.execute-api.us-east-1.amazonaws.com
RagCdkStack.OpenSearchEndpoint  = https://xxxx.us-east-1.aoss.amazonaws.com
```

## How to Load Documents

### 1. Upload Markdown files

```bash
# Single file
aws s3 cp my-document.md s3://rag-documents-ACCOUNT-REGION/

# Entire folder
aws s3 cp ./docs/ s3://rag-documents-ACCOUNT-REGION/ --recursive --include "*.md"
```

### 2. Upload PDF files

```bash
aws s3 cp report.pdf s3://rag-documents-ACCOUNT-REGION/
aws s3 cp ./pdfs/ s3://rag-documents-ACCOUNT-REGION/ --recursive --include "*.pdf"
```

The S3 upload automatically triggers the ingest Lambda. Each file is:

1. Downloaded from S3
2. Parsed (text extracted from Markdown or PDF)
3. Split into overlapping chunks (default: 800 chars, 100 char overlap)
4. Each chunk embedded via Bedrock Titan v2 (1024-dimension vectors)
5. Indexed in OpenSearch Serverless

### 3. Verify ingestion

Check CloudWatch Logs for the `rag-ingest` Lambda:

```bash
aws logs tail /aws/lambda/rag-ingest --follow
```

You should see structured JSON logs with:

- `"message": "Parsed markdown document"` or `"Parsed PDF document"`
- `"message": "Chunked document"` with `chunkCount`
- `"message": "Finished indexing document"` with `indexed` and `failed` counts

### 4. Verify OpenSearch has documents

```bash
# Get the collection endpoint from CDK output
ENDPOINT="https://xxxx.us-east-1.aoss.amazonaws.com"
INDEX="rag-docs"

# Count indexed documents (requires aws CLI with aoss signing, or use curl with SigV4)
curl -X GET "${ENDPOINT}/${INDEX}/_count" \
  --aws-sigv4 "aws:amz:us-east-1:aoss" \
  --user "${AWS_ACCESS_KEY_ID}:${AWS_SECRET_ACCESS_KEY}" \
  -H "x-amz-security-token: ${AWS_SESSION_TOKEN}"
```

## How to Query

### Using curl

```bash
API_URL="https://xxxx.execute-api.us-east-1.amazonaws.com"

curl -X POST "${API_URL}/query" \
  -H "Content-Type: application/json" \
  -d '{"question": "What is the main topic of the uploaded documents?"}'
```

### Example response

```json
{
  "answer": "ARKHO cumple un rol de aliado estratégico clave en la adopción de AWS en Chile, acelerando la implementación de inteligencia artificial y la competitividad empresarial.\n\nFuentes:\n- ARKHO y la llegada de AWS a Chile.pdf",
  "sources": [
    "ARKHO y la llegada de AWS a Chile.pdf",
    "Chile en la era de la nube soberana.pdf"
  ]
}
```

### With agent trace enabled

Set `INCLUDE_TRACE=true` in the Lambda environment (useful for debugging):

```json
{
  "answer": "Los documentos indexados son: ...",
  "sources": [],
  "trace": [
    {
      "tool": "list_available_sources",
      "input": {},
      "durationMs": 312,
      "ok": true
    }
  ]
}
```

### With session ID (for future conversation history)

```bash
curl -X POST "${API_URL}/query" \
  -H "Content-Type: application/json" \
  -d '{
    "question": "Explain the installation steps",
    "sessionId": "user-session-abc123"
  }'
```

### Using Postman

1. Method: **POST**
2. URL: `https://xxxx.execute-api.us-east-1.amazonaws.com/query`
3. Headers: `Content-Type: application/json`
4. Body (raw JSON):

   ```json
   { "question": "Your question here" }
   ```

## Environment Variables

**Ingest Lambda:**

| Variable | Default | Description |
|----------|---------|-------------|
| `OPENSEARCH_ENDPOINT` | (required) | AOSS collection endpoint |
| `OPENSEARCH_INDEX` | `rag-docs` | OpenSearch index name |
| `EMBEDDING_MODEL_ID` | `amazon.titan-embed-text-v2:0` | Bedrock embedding model |
| `CHUNK_SIZE` | `800` | Max characters per chunk |
| `CHUNK_OVERLAP` | `100` | Overlap characters between chunks |

**Query Lambda:**

| Variable | Default | Description |
|----------|---------|-------------|
| `OPENSEARCH_ENDPOINT` | (required) | AOSS collection endpoint |
| `OPENSEARCH_INDEX` | `rag-docs` | OpenSearch index name |
| `EMBEDDING_MODEL_ID` | `amazon.titan-embed-text-v2:0` | Must match ingest model |
| `LLM_MODEL_ID` | `amazon.nova-pro-v1:0` | Bedrock LLM for the agent |
| `TOP_K` | `5` | Default chunks per search (agent may override) |
| `MAX_AGENT_ITERATIONS` | `6` | ReAct loop cap |
| `INCLUDE_TRACE` | `false` | Set `true` to expose tool call trace in HTTP response |

> To switch to a Claude model (after enabling it in Bedrock console), update `LLM_MODEL_ID` — no code changes needed. The agent uses the Converse API, which is model-agnostic.

## Running Tests

```bash
# Unit tests
npm test

# Watch mode
npm run test -- --watch
```

Tests cover (49 tests across 5 suites):

| Suite | What it tests |
|-------|--------------|
| `chunker.test.ts` | Text splitting: single chunk, multi-chunk, overlap, edge cases |
| `prompt-builder.test.ts` | User prompt construction (deprecated generator) |
| `query/tools.test.ts` | `executeTool` dispatcher: routing, `top_k` clamping, unknown tool error |
| `query/agent.test.ts` | ReAct loop: `end_turn`, `tool_use` cycle, `MAX_ITERATIONS` cap, tool error propagation |
| `query/retriever.test.ts` | `searchKnowledgeBase`, `listSources`, `getMetadata` with OpenSearch mocks |

## Destroy / Cleanup

```bash
# WARNING: This deletes all resources including S3 bucket contents and OpenSearch index
cdk destroy --all
```

All resources have `RemovalPolicy.DESTROY` for dev use. For production, change to `RemovalPolicy.RETAIN`.

## Cost Estimates

Costs depend on usage. Below are rough estimates for light development use (us-east-1, 2025 pricing):

### OpenSearch Serverless

| Item | Cost |
|------|------|
| OCU minimum (2 OCUs always on) | ~$345/month |
| Storage | $0.024/GB/month |

> OpenSearch Serverless is the dominant cost. For very light use or demos, consider Aurora PostgreSQL with `pgvector` (much cheaper, but requires VPC setup). See PROJECT.md for the trade-offs.

### Amazon Bedrock

| Model | Pricing |
|-------|---------|
| Titan Text Embeddings v2 | $0.00002 / 1K tokens (input) |
| Amazon Nova Pro | ~$0.0008 / 1K input tokens, ~$0.0032 / 1K output tokens |

For 1,000 queries/day with the agentic loop (avg 2 iterations, 5 chunks each):

- Embedding calls (question + any re-queries): ~$0.01/day
- Nova Pro generation (2× Converse calls/query): ~$0.05/day

### Lambda + API Gateway

| Item | Cost |
|------|------|
| 1M Lambda requests | $0.20 |
| Compute (1024 MB, 15s avg — agentic) | ~$2.50/million invocations |
| HTTP API Gateway | $1.00/million calls |

### Total estimate

| Scenario | Monthly Cost |
|----------|-------------|
| Development (minimal traffic) | ~$350/month (dominated by AOSS) |
| Production (1K queries/day) | ~$355/month (Nova Pro ~6× cheaper than Claude Sonnet) |
| Using pgvector instead of AOSS | ~$10-20/month |

## Troubleshooting

### `cdk deploy` fails: "Bootstrap stack not found"

```bash
cdk bootstrap aws://ACCOUNT_ID/REGION
```

### Lambda: "Required environment variable OPENSEARCH_ENDPOINT is not set"

The OpenSearch collection endpoint is injected during CDK deploy. Ensure:

1. VectorStoreStack deployed successfully
2. IngestStack/QueryStack reference the output correctly
3. Re-deploy: `cdk deploy --all`

### Lambda: "AccessDeniedException" calling Bedrock

Two possible causes:

**a) Models not enabled in console:**

1. Go to Bedrock → Model access → Manage model access
2. Enable **Titan Text Embeddings V2** and **Amazon Nova Pro**
3. Click "Save changes" (instant for Amazon models)

**b) Cross-region inference profile (Claude models only):**
The IAM policy must include both the `inference-profile` ARN and the underlying `foundation-model` ARN. The `bedrockModelArns()` helper in `lib/constructs/bedrock-policy.ts` handles this automatically.

**c) Anthropic use case form not submitted:**
All Anthropic/Claude models require completing a use-case form in the Bedrock console before use. Amazon Nova models do not have this requirement.

### Lambda: OpenSearch "security_exception" (403)

The data access policy in VectorStoreStack grants access to the Lambda IAM role ARNs. If you change role names or re-create roles, re-deploy:

```bash
cdk deploy RagCdkStack/VectorStoreStack
```

### Lambda: "resource_already_exists_exception" in logs

This is expected and handled gracefully. The ingest Lambda tries to create the index on each cold start; if it already exists (HTTP 400), the error is silently ignored.

### Ingest Lambda: PDF parsing fails

Ensure the PDF is not password-protected or corrupted. Test with:

```bash
aws lambda invoke \
  --function-name rag-ingest \
  --payload '{}' \
  response.json
cat response.json
```

Check CloudWatch logs for detailed error messages.

### Query returns "No tengo esa información en los documentos indexados"

The agent searched and found nothing relevant. Either:

1. Documents haven't been ingested yet — check CloudWatch logs for `rag-ingest`
2. Enable trace (`INCLUDE_TRACE=true`) to see which tool calls were made and what they returned
3. The OpenSearch index is empty — verify with the count query above

### Agent seems slow or iterates too many times

- Check CloudWatch logs for `agent_iteration` entries — if avg > 3, the system prompt may need tuning
- Reduce `MAX_AGENT_ITERATIONS` to 4 for faster responses
- Switch to `amazon.nova-lite-v1:0` for lower latency (validate quality first)

### High latency on first query

Lambda cold starts + OpenSearch connection initialization can take 3-8 seconds. Subsequent queries (warm starts) are faster (1-3 seconds). For production, enable Provisioned Concurrency on the query Lambda.

## Project Structure

```
rag-cdk/
├── bin/
│   └── rag-cdk.ts              # CDK app entry point
├── lib/
│   ├── rag-cdk-stack.ts        # Root stack (orchestrates all nested stacks)
│   ├── stacks/
│   │   ├── storage-stack.ts    # S3 bucket for documents
│   │   ├── vector-store-stack.ts # OpenSearch Serverless collection + policies
│   │   ├── ingest-stack.ts     # Ingest Lambda + S3 triggers
│   │   └── query-stack.ts      # Query Lambda + HTTP API Gateway
│   └── constructs/
│       └── bedrock-policy.ts   # IAM helpers for Bedrock + AOSS
├── lambdas/
│   ├── ingest/
│   │   ├── index.ts            # Handler: parse → chunk → embed → index
│   │   ├── parsers/
│   │   │   ├── markdown.ts     # Markdown → plain text
│   │   │   └── pdf.ts          # PDF → text + page count
│   │   ├── chunker.ts          # Recursive character splitter with overlap
│   │   ├── embedder.ts         # Bedrock Titan embedding
│   │   └── indexer.ts          # OpenSearch AOSS index management
│   └── query/
│       ├── index.ts            # Handler: validates input, calls runAgent
│       ├── agent.ts            # ReAct loop over Bedrock Converse API
│       ├── tools.ts            # TOOL_CONFIG + executeTool dispatcher
│       ├── prompt.ts           # Agent system prompt
│       ├── types.ts            # AgentResult, ToolTrace interfaces
│       ├── retriever.ts        # searchKnowledgeBase, listSources, getMetadata
│       └── generator.ts        # DEPRECATED — replaced by agent.ts
├── test/
│   ├── chunker.test.ts         # Unit tests for chunkText
│   ├── prompt-builder.test.ts  # Unit tests for buildUserPrompt
│   └── query/
│       ├── agent.test.ts       # ReAct loop unit tests
│       ├── tools.test.ts       # Tool dispatcher unit tests
│       └── retriever.test.ts   # Retriever function unit tests
├── cdk.json
├── package.json
├── tsconfig.json
└── README.md
```

## Development Guide

### Changing the embedding model

If you switch embedding models (e.g., from Titan to Cohere), you must reindex all documents because vector spaces are model-specific:

1. Update `EMBEDDING_MODEL_ID` in `ingest-stack.ts` and `query-stack.ts`
2. Update the `dimensions` in `indexer.ts` if the new model has different dimensions
3. Delete the old OpenSearch index (or create a new one with a different name)
4. Re-deploy: `cdk deploy --all`
5. Re-upload all documents to S3

### Reindexing all documents

```bash
# 1. List all objects in the bucket
aws s3 ls s3://rag-documents-ACCOUNT-REGION/ --recursive

# 2. Use S3 batch operations OR trigger the Lambda directly
aws lambda invoke \
  --function-name rag-ingest \
  --payload '{"Records":[{"s3":{"bucket":{"name":"rag-documents-ACCOUNT-REGION"},"object":{"key":"my-doc.md"}}}]}' \
  response.json
```

### Adding new file formats

1. Add a parser in `lambdas/ingest/parsers/`
2. Update `lambdas/ingest/index.ts` to handle the new extension
3. Add the new suffix to the S3 event notifications in `ingest-stack.ts`

## Security Notes

- All S3 bucket access is blocked publicly; only the ingest Lambda role can read objects.
- OpenSearch Serverless uses a data access policy that explicitly grants only the ingest and query Lambda roles.
- Bedrock invocation is restricted to specific model ARNs (not `*`).
- API Gateway CORS is set to `*` for development. For production, restrict to your frontend domain.
- RemovalPolicy is set to DESTROY for development convenience. Change to RETAIN for production.

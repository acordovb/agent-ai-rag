# RAG Chatbot on AWS

A production-ready Retrieval-Augmented Generation (RAG) system built on AWS using CDK with TypeScript. Upload documents (Markdown and PDF), ask questions in natural language, and get grounded answers with source citations — powered by Amazon Bedrock and OpenSearch Serverless.

## Architecture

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
┌─────────────────────┐         ┌──────────────────────┐
│  Lambda: Query      │────────▶│  Bedrock: Titan v2   │
│                     │  embed  │  (Embeddings)        │
└────────┬────────────┘         └──────────────────────┘
         │ vector
         ▼
┌─────────────────────┐
│  OpenSearch         │  kNN top-K
│  Serverless         │──────────┐
│  (VECTORSEARCH)     │          │
└─────────────────────┘          │
                                  ▼
┌─────────────────────┐         ┌──────────────────────┐
│  Lambda: Query      │────────▶│  Bedrock: Claude     │
│  (prompt + context) │         │  (Answer generation) │
└────────┬────────────┘         └──────────────────────┘
         │ {"answer": "...", "sources": [...]}
         ▼
      Usuario

─── Ingestion flow (triggered by S3 upload) ───

┌─────────────────┐
│  S3: documents  │  (.md, .pdf)
└────────┬────────┘
         │ S3 ObjectCreated event
         ▼
┌─────────────────────┐
│  Lambda: Ingest     │── parse ──▶ markdown / pdf parser
│                     │── chunk ──▶ recursive character splitter
└────────┬────────────┘── embed ──▶ Bedrock Titan v2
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
| **Lambda (Query)** | Embeds questions, retrieves chunks, generates answers |
| **Amazon Bedrock** | Embeddings: Titan Text Embeddings v2; Generation: Claude Sonnet |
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
   - Enable: **Amazon Titan Text Embeddings V2**
   - Enable: **Anthropic Claude Sonnet** (or the version in use)
   - Approval is instant for most models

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
  "answer": "Based on the documents provided, the main topics covered are...\n\n[Fuente: guide.md]\n[Fuente: report.pdf, página 3]",
  "sources": [
    { "source": "guide.md" },
    { "source": "report.pdf", "page": 3 }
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

| Variable | Default | Description |
|----------|---------|-------------|
| `OPENSEARCH_ENDPOINT` | (required) | AOSS collection endpoint |
| `OPENSEARCH_INDEX` | `rag-docs` | OpenSearch index name |
| `EMBEDDING_MODEL_ID` | `amazon.titan-embed-text-v2:0` | Bedrock embedding model |
| `LLM_MODEL_ID` | `anthropic.claude-sonnet-4-5-20250929-v1:0` | Bedrock LLM model |
| `CHUNK_SIZE` | `800` | Max characters per chunk |
| `CHUNK_OVERLAP` | `100` | Overlap characters between chunks |
| `TOP_K` | `5` | Number of chunks to retrieve |

## Running Tests

```bash
# Unit tests
npm test

# Watch mode
npm run test -- --watch
```

Tests cover:
- `chunker.test.ts`: Text splitting logic (single chunk, multi-chunk, overlap, edge cases)
- `prompt-builder.test.ts`: User prompt construction (context blocks, source citations, question placement)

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
| Titan Embeddings v2 | $0.00002 / 1K tokens (input) |
| Claude Sonnet | ~$0.003 / 1K input tokens, ~$0.015 / 1K output tokens |

For 1,000 queries/day with 5 chunks of 800 chars each:
- Embedding calls: ~$0.01/day
- Claude generation: ~$0.30/day

### Lambda + API Gateway

| Item | Cost |
|------|------|
| 1M Lambda requests | $0.20 |
| Compute (512 MB, 30s avg) | ~$1.00/million invocations |
| HTTP API Gateway | $1.00/million calls |

### Total estimate

| Scenario | Monthly Cost |
|----------|-------------|
| Development (minimal traffic) | ~$350/month (dominated by AOSS) |
| Production (1K queries/day) | ~$360-370/month |
| Using pgvector instead | ~$20-50/month |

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

Enable the models in the AWS Console:
1. Go to Bedrock → Model access → Manage model access
2. Enable Titan Text Embeddings V2 and Claude Sonnet
3. Click "Save changes" (takes 1-2 minutes)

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

### Query returns "No tengo información suficiente..."

This means the question has no matching content in OpenSearch. Either:
1. Documents haven't been ingested yet — check CloudWatch logs for `rag-ingest`
2. The question is phrased very differently from the document content — try rephrasing
3. The OpenSearch index is empty — verify with the count query above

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
│   │   ├── embedder.ts         # Bedrock Titan/Cohere embedding
│   │   └── indexer.ts          # OpenSearch AOSS index management
│   └── query/
│       ├── index.ts            # Handler: embed → retrieve → generate
│       ├── retriever.ts        # OpenSearch kNN vector search
│       └── generator.ts        # Claude prompt builder + Bedrock invocation
├── test/
│   ├── chunker.test.ts         # Unit tests for chunkText
│   └── prompt-builder.test.ts  # Unit tests for buildUserPrompt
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

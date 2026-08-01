

# Chatbot RAG en AWS

Un sistema de Generación Aumentada con Recuperación (RAG) listo para producción, construido en AWS utilizando CDK con TypeScript. Carga documentos (Markdown y PDF), formula preguntas en lenguaje natural y obtén respuestas fundamentadas con citas de las fuentes — impulsado por Amazon Bedrock y OpenSearch Serverless.

## Arquitectura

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

## Servicios de AWS Utilizados

| Servicio | Propósito |
|---------|---------|
| **S3** | Almacena documentos de origen (Markdown, PDF) |
| **Lambda (Ingest)** | Analiza, divide en fragmentos, genera embeddings e indexa documentos |
| **Lambda (Query)** | Genera embeddings de preguntas, recupera fragmentos y genera respuestas |
| **Amazon Bedrock** | Embeddings: Titan Text Embeddings v2; Generación: Claude Sonnet |
| **OpenSearch Serverless** | Base de datos vectorial (colección VECTORSEARCH) |
| **HTTP API Gateway** | Endpoint público para solicitudes POST /query |
| **CloudWatch** | Registros JSON estructurados de ambas Lambdas |
| **IAM** | Roles de menor privilegio para el acceso a Bedrock y OpenSearch |

## Requisitos Previos

1. **AWS CLI** configurado con las credenciales adecuadas:
   ```bash
   aws configure
   # or use AWS SSO: aws sso login --profile your-profile
   ```

2. **Node.js 20+** y **npm**:
   ```bash
   node --version  # v20.x or higher
   npm --version
   ```

3. **AWS CDK v2** instalado globalmente:
   ```bash
   npm install -g aws-cdk
   cdk --version  # 2.x.x
   ```

4. **CDK inicializado (bootstrap)** en tu cuenta/región objetivo (configuración única):
   ```bash
   cdk bootstrap aws://YOUR_ACCOUNT_ID/YOUR_REGION
   # Example:
   cdk bootstrap aws://123456789012/us-east-1
   ```

5. **Acceso a modelos de Amazon Bedrock habilitado** (una vez por cuenta/región):
   - Ve a AWS Console → Amazon Bedrock → Model access
   - Habilita: **Amazon Titan Text Embeddings V2**
   - Habilita: **Anthropic Claude Sonnet** (o la versión en uso)
   - La aprobación es instantánea para la mayoría de los modelos

## Instalación

```bash
cd rag-cdk
npm install
```

## Despliegue

```bash
# Deploy all stacks
cdk deploy --all

# Or deploy step by step
cdk deploy RagCdkStack/StorageStack
cdk deploy RagCdkStack/VectorStoreStack
cdk deploy RagCdkStack/IngestStack
cdk deploy RagCdkStack/QueryStack
```

El primer despliegue completo tarda entre 10 y 15 minutos (la creación de la colección OpenSearch Serverless es lenta).

Después del despliegue, toma nota de las salidas:
```
RagCdkStack.DocumentsBucketName = rag-documents-123456789012-us-east-1
RagCdkStack.QueryApiUrl         = https://xxxx.execute-api.us-east-1.amazonaws.com
RagCdkStack.OpenSearchEndpoint  = https://xxxx.us-east-1.aoss.amazonaws.com
```

## Cómo Cargar Documentos

### 1. Cargar archivos Markdown

```bash
# Single file
aws s3 cp my-document.md s3://rag-documents-ACCOUNT-REGION/

# Entire folder
aws s3 cp ./docs/ s3://rag-documents-ACCOUNT-REGION/ --recursive --include "*.md"
```

### 2. Cargar archivos PDF

```bash
aws s3 cp report.pdf s3://rag-documents-ACCOUNT-REGION/
aws s3 cp ./pdfs/ s3://rag-documents-ACCOUNT-REGION/ --recursive --include "*.pdf"
```

La carga en S3 desencadena automáticamente la Lambda de ingestión. Cada archivo es:
1. Descargado desde S3
2. Analizado (texto extraído de Markdown o PDF)
3. Dividido en fragmentos superpuestos (predeterminado: 800 caracteres, 100 de solapamiento)
4. Cada fragmento se convierte en embedding mediante Bedrock Titan v2 (vectores de 1024 dimensiones)
5. Indexado en OpenSearch Serverless

### 3. Verificar la ingestión

Consulta los registros de CloudWatch para la Lambda `rag-ingest`:
```bash
aws logs tail /aws/lambda/rag-ingest --follow
```

Deberías ver registros JSON estructurados con:
- `"message": "Parsed markdown document"` o `"Parsed PDF document"`
- `"message": "Chunked document"` con `chunkCount`
- `"message": "Finished indexing document"` con los contadores de `indexed` y `failed`

### 4. Verificar que OpenSearch tiene documentos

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

## Cómo Consultar

### Usando curl

```bash
API_URL="https://xxxx.execute-api.us-east-1.amazonaws.com"

curl -X POST "${API_URL}/query" \
  -H "Content-Type: application/json" \
  -d '{"question": "What is the main topic of the uploaded documents?"}'
```

### Ejemplo de respuesta

```json
{
  "answer": "Based on the documents provided, the main topics covered are...\n\n[Fuente: guide.md]\n[Fuente: report.pdf, página 3]",
  "sources": [
    { "source": "guide.md" },
    { "source": "report.pdf", "page": 3 }
  ]
}
```

### Con ID de sesión (para historial de conversación futuro)

```bash
curl -X POST "${API_URL}/query" \
  -H "Content-Type: application/json" \
  -d '{
    "question": "Explain the installation steps",
    "sessionId": "user-session-abc123"
  }'
```

### Usando Postman

1. Método: **POST**
2. URL: `https://xxxx.execute-api.us-east-1.amazonaws.com/query`
3. Encabezados: `Content-Type: application/json`
4. Cuerpo (JSON sin procesar):
   ```json
   { "question": "Your question here" }
   ```

## Variables de Entorno

| Variable | Predeterminado | Descripción |
|----------|---------|-------------|
| `OPENSEARCH_ENDPOINT` | (requerido) | Endpoint de la colección AOSS |
| `OPENSEARCH_INDEX` | `rag-docs` | Nombre del índice de OpenSearch |
| `EMBEDDING_MODEL_ID` | `amazon.titan-embed-text-v2:0` | Modelo de embedding de Bedrock |
| `LLM_MODEL_ID` | `anthropic.claude-sonnet-4-5-20250929-v1:0` | Modelo LLM de Bedrock |
| `CHUNK_SIZE` | `800` | Máximo de caracteres por fragmento |
| `CHUNK_OVERLAP` | `100` | Caracteres de solapamiento entre fragmentos |
| `TOP_K` | `5` | Número de fragmentos a recuperar |

## Ejecutar Pruebas

```bash
# Unit tests
npm test

# Watch mode
npm run test -- --watch
```

Las pruebas cubren:
- `chunker.test.ts`: Lógica de división de texto (fragmento único, múltiples fragmentos, solapamiento, casos borde)
- `prompt-builder.test.ts`: Construcción del prompt del usuario (bloques de contexto, citas de fuentes, ubicación de la pregunta)

## Destruir / Limpiar

```bash
# WARNING: This deletes all resources including S3 bucket contents and OpenSearch index
cdk destroy --all
```

Todos los recursos tienen `RemovalPolicy.DESTROY` para uso en desarrollo. Para producción, cámbialo a `RemovalPolicy.RETAIN`.

## Estimaciones de Costos

Los costos dependen del uso. A continuación se muestran estimaciones aproximadas para un uso ligero de desarrollo (us-east-1, precios 2025):

### OpenSearch Serverless

| Elemento | Costo |
|------|------|
| Mínimo de OCU (2 OCUs siempre encendidas) | ~$345/mes |
| Almacenamiento | $0.024/GB/mes |

> OpenSearch Serverless es el costo dominante. Para un uso muy ligero o demostraciones, considera Aurora PostgreSQL con `pgvector` (mucho más económico, pero requiere configuración de VPC). Consulta PROJECT.md para los compensaciones.

### Amazon Bedrock

| Modelo | Precio |
|-------|---------|
| Titan Embeddings v2 | $0.00002 / 1K tokens (entrada) |
| Claude Sonnet | ~$0.003 / 1K tokens de entrada, ~$0.015 / 1K tokens de salida |

Para 1,000 consultas/día con 5 fragmentos de 800 caracteres cada uno:
- Llamadas de embedding: ~$0.01/día
- Generación de Claude: ~$0.30/día

### Lambda + API Gateway

| Elemento | Costo |
|------|------|
| 1M de solicitudes Lambda | $0.20 |
| Cómputo (512 MB, 30s promedio) | ~$1.00/millón de invocaciones |
| HTTP API Gateway | $1.00/millón de llamadas |

### Estimación total

| Escenario | Costo Mensual |
|----------|-------------|
| Desarrollo (tráfico mínimo) | ~$350/mes (dominado por AOSS) |
| Producción (1K consultas/día) | ~$360-370/mes |
| Usando pgvector en su lugar | ~$20-50/mes |

## Solución de Problemas

### `cdk deploy` falla: "Bootstrap stack not found"

```bash
cdk bootstrap aws://ACCOUNT_ID/REGION
```

### Lambda: "Required environment variable OPENSEARCH_ENDPOINT is not set"

El endpoint de la colección OpenSearch se inyecta durante el despliegue de CDK. Asegúrate de:
1. VectorStoreStack se desplegó correctamente
2. IngestStack/QueryStack hacen referencia a la salida correctamente
3. Vuelve a desplegar: `cdk deploy --all`

### Lambda: "AccessDeniedException" al llamar a Bedrock

Habilita los modelos en la Consola de AWS:
1. Ve a Bedrock → Model access → Manage model access
2. Habilita Titan Text Embeddings V2 y Claude Sonnet
3. Haz clic en "Save changes" (tarda 1-2 minutos)

### Lambda: OpenSearch "security_exception" (403)

La política de acceso a datos en VectorStoreStack otorga acceso a los ARNs de los roles IAM de las Lambdas. Si cambias los nombres de los roles o recreas los roles, vuelve a desplegar:
```bash
cdk deploy RagCdkStack/VectorStoreStack
```

### Lambda: "resource_already_exists_exception" en los registros

Esto es esperado y se maneja de forma segura. La Lambda de ingestión intenta crear el índice en cada arranque en frío; si ya existe (HTTP 400), el error se ignora silenciosamente.

### Lambda de ingestión: el análisis de PDF falla

Asegúrate de que el PDF no tenga contraseña ni esté corrupto. Prueba con:
```bash
aws lambda invoke \
  --function-name rag-ingest \
  --payload '{}' \
  response.json
cat response.json
```

Revisa los registros de CloudWatch para mensajes de error detallados.

### La consulta devuelve "No tengo información suficiente..."

Esto significa que la pregunta no tiene contenido coincidente en OpenSearch. O bien:
1. Los documentos aún no han sido ingeridos — revisa los registros de CloudWatch para `rag-ingest`
2. La pregunta está formulada muy diferente al contenido del documento — intenta reescribirla
3. El índice de OpenSearch está vacío — verifica con la consulta de conteo anterior

### Alta latencia en la primera consulta

Los arranques en frío de Lambda + la inicialización de la conexión con OpenSearch pueden tardar entre 3 y 8 segundos. Las consultas posteriores (arranques en caliente) son más rápidas (1-3 segundos). Para producción, habilita Concurrency Provisionada (Provisioned Concurrency) en la Lambda de consulta.

## Estructura del Proyecto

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

## Guía de Desarrollo

### Cambiar el modelo de embeddings

Si cambias de modelo de embeddings (por ejemplo, de Titan a Cohere), debes reindexar todos los documentos porque los espacios vectoriales son específicos del modelo:

1. Actualiza `EMBEDDING_MODEL_ID` en `ingest-stack.ts` y `query-stack.ts`
2. Actualiza las `dimensions` en `indexer.ts` si el nuevo modelo tiene diferentes dimensiones
3. Elimina el índice antiguo de OpenSearch (o crea uno nuevo con un nombre diferente)
4. Vuelve a desplegar: `cdk deploy --all`
5. Vuelve a cargar todos los documentos en S3

### Reindexar todos los documentos

```bash
# 1. List all objects in the bucket
aws s3 ls s3://rag-documents-ACCOUNT-REGION/ --recursive

# 2. Use S3 batch operations OR trigger the Lambda directly
aws lambda invoke \
  --function-name rag-ingest \
  --payload '{"Records":[{"s3":{"bucket":{"name":"rag-documents-ACCOUNT-REGION"},"object":{"key":"my-doc.md"}}}]}' \
  response.json
```

### Agregar nuevos formatos de archivo

1. Agrega un analizador (parser) en `lambdas/ingest/parsers/`
2. Actualiza `lambdas/ingest/index.ts` para manejar la nueva extensión
3. Agrega el nuevo sufijo a las notificaciones de eventos S3 en `ingest-stack.ts`

## Notas de Seguridad

- Todo el acceso al bucket S3 está bloqueado públicamente; solo el rol de la Lambda de ingestión puede leer los objetos.
- OpenSearch Serverless utiliza una política de acceso a datos que otorga explícitamente acceso solo a los roles de las Lambdas de ingestión y consulta.
- La invocación de Bedrock está restringida a ARNs de modelos específicos (no `*`).
- CORS en API Gateway está configurado en `*` para desarrollo. Para producción, restríngelo al dominio de tu frontend.
- RemovalPolicy está configurado en DESTROY para conveniencia en desarrollo. Cámbialo a RETAIN para producción.

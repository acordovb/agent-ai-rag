import * as cdk from 'aws-cdk-lib';
import * as apigatewayv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as apigatewayv2Integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as lambdaNodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as path from 'path';
import { Construct } from 'constructs';
import {
  createBedrockInvokePolicy,
  bedrockModelArns,
  createAossApiAccessPolicy,
} from '../constructs/bedrock-policy';

export interface QueryConstructProps {
  /** The OpenSearch Serverless collection endpoint (https://...). */
  opensearchEndpoint: string;
  /** The ARN of the OpenSearch Serverless collection. */
  collectionArn: string;
  /** OpenSearch index name. Defaults to "rag-docs". */
  indexName?: string;
  /** Bedrock embedding model ID. Must match the one used during ingestion. */
  embeddingModelId?: string;
  /** Bedrock LLM model ID for answer generation. */
  llmModelId?: string;
  /** Number of top-K chunks to retrieve from OpenSearch. Defaults to 5. */
  topK?: number;
  /** CORS allowed origins. Defaults to all origins (*). */
  corsAllowedOrigins?: string[];
  /** IAM role to use for the Lambda. Must be in the same stack. */
  lambdaRole: iam.IRole;
  /** AWS region (for constructing Bedrock model ARNs). */
  region: string;
  /** AWS account ID (for constructing Bedrock model ARNs). */
  account: string;
}

/**
 * QueryConstruct provisions the Lambda function and HTTP API Gateway that handle
 * user questions. It embeds the question, retrieves relevant chunks from
 * OpenSearch, and generates an answer using Claude via Amazon Bedrock.
 *
 * Resources:
 * - NodejsFunction (bundled with esbuild)
 * - HTTP API Gateway with POST /query route
 * - CORS configuration
 * - IAM policies attached to the provided lambdaRole
 */
export class QueryConstruct extends Construct {
  /** The query Lambda function. */
  public readonly lambdaFunction: lambdaNodejs.NodejsFunction;

  /** The HTTP API Gateway URL. */
  public readonly apiUrl: string;

  constructor(scope: Construct, id: string, props: QueryConstructProps) {
    super(scope, id);

    const indexName = props.indexName ?? 'rag-docs';
    const embeddingModelId = props.embeddingModelId ?? 'amazon.titan-embed-text-v2:0';
    const llmModelId = props.llmModelId ?? 'amazon.nova-pro-v1:0';
    const topK = props.topK ?? 5;
    const corsAllowedOrigins = props.corsAllowedOrigins ?? ['*'];

    // bedrock:InvokeModel on both embedding and LLM models (inference profiles need
    // both the inference-profile ARN and the underlying foundation-model ARN)
    props.lambdaRole.addToPrincipalPolicy(
      createBedrockInvokePolicy([
        ...bedrockModelArns(embeddingModelId, props.region, props.account),
        ...bedrockModelArns(llmModelId, props.region, props.account),
      ])
    );

    // aoss:APIAccessAll on the collection
    props.lambdaRole.addToPrincipalPolicy(
      createAossApiAccessPolicy(props.collectionArn)
    );

    // The query Lambda function
    this.lambdaFunction = new lambdaNodejs.NodejsFunction(this, 'QueryFunction', {
      functionName: 'rag-query',
      description:
        'Handles user queries: embed question → retrieve from OpenSearch → generate answer via Claude',
      runtime: lambda.Runtime.NODEJS_20_X,
      role: props.lambdaRole,
      entry: path.join(__dirname, '../../lambdas/query/index.ts'),
      handler: 'handler',
      timeout: cdk.Duration.seconds(60),
      memorySize: 1024,
      bundling: {
        minify: false,
        sourceMap: true,
        target: 'node20',
        externalModules: [],
      },
      environment: {
        POWERTOOLS_SERVICE_NAME: 'rag-query',
        LOG_LEVEL: 'INFO',
        OPENSEARCH_ENDPOINT: props.opensearchEndpoint,
        OPENSEARCH_INDEX: indexName,
        EMBEDDING_MODEL_ID: embeddingModelId,
        LLM_MODEL_ID: llmModelId,
        TOP_K: String(topK),
        AWS_NODEJS_CONNECTION_REUSE_ENABLED: '1',
        MAX_AGENT_ITERATIONS: '6',
        INCLUDE_TRACE: 'false',
      },
    });

    // HTTP API Gateway
    const httpApi = new apigatewayv2.HttpApi(this, 'QueryApi', {
      apiName: 'rag-query-api',
      description: 'RAG Chatbot query endpoint',
      corsPreflight: {
        allowHeaders: ['Content-Type', 'Authorization', 'X-Session-Id'],
        allowMethods: [
          apigatewayv2.CorsHttpMethod.POST,
          apigatewayv2.CorsHttpMethod.OPTIONS,
        ],
        allowOrigins: corsAllowedOrigins,
        maxAge: cdk.Duration.hours(1),
      },
    });

    const lambdaIntegration = new apigatewayv2Integrations.HttpLambdaIntegration(
      'QueryIntegration',
      this.lambdaFunction
    );

    httpApi.addRoutes({
      path: '/query',
      methods: [apigatewayv2.HttpMethod.POST],
      integration: lambdaIntegration,
    });

    this.apiUrl = httpApi.apiEndpoint;
  }
}

// ── Legacy Stack wrapper for standalone deployment ────────────────────────────

export interface QueryStackProps extends cdk.StackProps {
  opensearchEndpoint: string;
  collectionArn: string;
  indexName?: string;
  embeddingModelId?: string;
  llmModelId?: string;
  topK?: number;
  corsAllowedOrigins?: string[];
  existingRole?: iam.Role;
}

/**
 * QueryStack wraps QueryConstruct as a deployable CloudFormation stack.
 */
export class QueryStack extends cdk.Stack {
  public readonly lambdaFunction: lambdaNodejs.NodejsFunction;
  public readonly lambdaRole: iam.Role;
  public readonly apiUrl: string;

  constructor(scope: Construct, id: string, props: QueryStackProps) {
    super(scope, id, props);

    this.lambdaRole =
      props.existingRole ??
      new iam.Role(this, 'QueryLambdaRole', {
        assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
        managedPolicies: [
          iam.ManagedPolicy.fromAwsManagedPolicyName(
            'service-role/AWSLambdaBasicExecutionRole'
          ),
        ],
      });

    const construct = new QueryConstruct(this, 'Query', {
      opensearchEndpoint: props.opensearchEndpoint,
      collectionArn: props.collectionArn,
      indexName: props.indexName,
      embeddingModelId: props.embeddingModelId,
      llmModelId: props.llmModelId,
      topK: props.topK,
      corsAllowedOrigins: props.corsAllowedOrigins,
      lambdaRole: this.lambdaRole,
      region: this.region,
      account: this.account,
    });

    this.lambdaFunction = construct.lambdaFunction;
    this.apiUrl = construct.apiUrl;

    new cdk.CfnOutput(this, 'ApiUrl', {
      value: this.apiUrl,
      description: 'HTTP API Gateway URL for the RAG query endpoint',
    });

    new cdk.CfnOutput(this, 'QueryEndpoint', {
      value: `${this.apiUrl}/query`,
      description: 'Full URL for the POST /query endpoint',
    });
  }
}

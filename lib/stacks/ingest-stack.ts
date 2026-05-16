import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as lambdaNodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3n from 'aws-cdk-lib/aws-s3-notifications';
import * as path from 'path';
import { Construct } from 'constructs';
import {
  createBedrockInvokePolicy,
  bedrockModelArns,
  createAossApiAccessPolicy,
} from '../constructs/bedrock-policy';

export interface IngestConstructProps {
  /** The S3 bucket containing source documents. */
  documentsBucket: s3.IBucket;
  /** The OpenSearch Serverless collection endpoint (https://...). */
  opensearchEndpoint: string;
  /** The ARN of the OpenSearch Serverless collection. */
  collectionArn: string;
  /** OpenSearch index name. Defaults to "rag-docs". */
  indexName?: string;
  /** Bedrock embedding model ID. Defaults to amazon.titan-embed-text-v2:0. */
  embeddingModelId?: string;
  /** Chunk size in characters. Defaults to 800. */
  chunkSize?: number;
  /** Chunk overlap in characters. Defaults to 100. */
  chunkOverlap?: number;
  /** IAM role to use for the Lambda. Must be in the same stack. */
  lambdaRole: iam.IRole;
  /** AWS region (for constructing Bedrock model ARNs). */
  region: string;
  /** AWS account ID (for constructing Bedrock model ARNs). */
  account: string;
}

/**
 * IngestConstruct provisions the Lambda function that processes documents uploaded
 * to S3. It parses, chunks, embeds via Bedrock, and indexes them into
 * OpenSearch Serverless.
 *
 * Resources:
 * - NodejsFunction (bundled with esbuild)
 * - S3 event notifications for .md and .pdf files
 * - IAM policies attached to the provided lambdaRole
 */
export class IngestConstruct extends Construct {
  /** The ingest Lambda function. */
  public readonly lambdaFunction: lambdaNodejs.NodejsFunction;

  constructor(scope: Construct, id: string, props: IngestConstructProps) {
    super(scope, id);

    const indexName = props.indexName ?? 'rag-docs';
    const embeddingModelId = props.embeddingModelId ?? 'amazon.titan-embed-text-v2:0';
    const chunkSize = props.chunkSize ?? 800;
    const chunkOverlap = props.chunkOverlap ?? 100;

    // s3:GetObject permission on the documents bucket
    props.lambdaRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ['s3:GetObject'],
        resources: [`${props.documentsBucket.bucketArn}/*`],
      })
    );

    // bedrock:InvokeModel on the embedding model (returns all required ARNs)
    props.lambdaRole.addToPrincipalPolicy(
      createBedrockInvokePolicy(bedrockModelArns(embeddingModelId, props.region, props.account))
    );

    // aoss:APIAccessAll on the collection
    props.lambdaRole.addToPrincipalPolicy(
      createAossApiAccessPolicy(props.collectionArn)
    );

    // The ingest Lambda function
    this.lambdaFunction = new lambdaNodejs.NodejsFunction(this, 'IngestFunction', {
      functionName: 'rag-ingest',
      description:
        'Processes documents from S3: parse → chunk → embed (Bedrock Titan) → index (OpenSearch)',
      runtime: lambda.Runtime.NODEJS_20_X,
      role: props.lambdaRole,
      entry: path.join(__dirname, '../../lambdas/ingest/index.ts'),
      handler: 'handler',
      timeout: cdk.Duration.minutes(5),
      memorySize: 1024,
      bundling: {
        minify: false,
        sourceMap: true,
        target: 'node20',
        // Bundle all dependencies (including OpenSearch client, AWS SDK v3)
        externalModules: [],
        // pdf-parse needs to be installed as a native node_module
        nodeModules: ['pdf-parse'],
        // pdf-parse tries to read a test file at require time in some versions;
        // create a stub to prevent a runtime error
        commandHooks: {
          beforeBundling(_inputDir: string, _outputDir: string): string[] {
            return [];
          },
          afterBundling(_inputDir: string, outputDir: string): string[] {
            return [
              `mkdir -p "${outputDir}/test/data"`,
              `touch "${outputDir}/test/data/05-versions-space.pdf"`,
            ];
          },
          beforeInstall(_inputDir: string, _outputDir: string): string[] {
            return [];
          },
        },
      },
      environment: {
        POWERTOOLS_SERVICE_NAME: 'rag-ingest',
        LOG_LEVEL: 'INFO',
        OPENSEARCH_ENDPOINT: props.opensearchEndpoint,
        OPENSEARCH_INDEX: indexName,
        EMBEDDING_MODEL_ID: embeddingModelId,
        CHUNK_SIZE: String(chunkSize),
        CHUNK_OVERLAP: String(chunkOverlap),
        AWS_NODEJS_CONNECTION_REUSE_ENABLED: '1',
      },
    });

    // S3 event notifications for .md and .pdf files
    props.documentsBucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(this.lambdaFunction),
      { suffix: '.md' }
    );

    props.documentsBucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(this.lambdaFunction),
      { suffix: '.pdf' }
    );
  }
}

// ── Legacy Stack wrapper for standalone deployment ────────────────────────────

export interface IngestStackProps extends cdk.StackProps {
  documentsBucket: s3.IBucket;
  opensearchEndpoint: string;
  collectionArn: string;
  indexName?: string;
  embeddingModelId?: string;
  chunkSize?: number;
  chunkOverlap?: number;
  existingRole?: iam.Role;
}

/**
 * IngestStack wraps IngestConstruct as a deployable CloudFormation stack.
 * For standalone deployment. Note: cross-stack S3 notifications are not
 * supported directly; use IngestConstruct in a shared stack instead.
 */
export class IngestStack extends cdk.Stack {
  public readonly lambdaFunction: lambdaNodejs.NodejsFunction;
  public readonly lambdaRole: iam.Role;

  constructor(scope: Construct, id: string, props: IngestStackProps) {
    super(scope, id, props);

    this.lambdaRole =
      props.existingRole ??
      new iam.Role(this, 'IngestLambdaRole', {
        assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
        managedPolicies: [
          iam.ManagedPolicy.fromAwsManagedPolicyName(
            'service-role/AWSLambdaBasicExecutionRole'
          ),
        ],
      });

    const construct = new IngestConstruct(this, 'Ingest', {
      documentsBucket: props.documentsBucket,
      opensearchEndpoint: props.opensearchEndpoint,
      collectionArn: props.collectionArn,
      indexName: props.indexName,
      embeddingModelId: props.embeddingModelId,
      chunkSize: props.chunkSize,
      chunkOverlap: props.chunkOverlap,
      lambdaRole: this.lambdaRole,
      region: this.region,
      account: this.account,
    });

    this.lambdaFunction = construct.lambdaFunction;

    new cdk.CfnOutput(this, 'IngestFunctionArn', {
      value: this.lambdaFunction.functionArn,
      description: 'ARN of the RAG ingest Lambda function',
    });
  }
}

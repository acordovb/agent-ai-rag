import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';
import { StorageConstruct } from './stacks/storage-stack';
import { VectorStoreConstruct } from './stacks/vector-store-stack';
import { IngestConstruct } from './stacks/ingest-stack';
import { QueryConstruct } from './stacks/query-stack';

/**
 * RagCdkStack is the single deployable CloudFormation stack for the RAG
 * (Retrieval-Augmented Generation) chatbot system.
 *
 * The code is organized into logical construct groups:
 * - StorageConstruct:    S3 bucket for source documents
 * - VectorStoreConstruct: OpenSearch Serverless collection
 * - IngestConstruct:     Lambda for parsing, chunking, embedding, and indexing
 * - QueryConstruct:      Lambda + API Gateway for answering user questions
 *
 * All resources are in a single CloudFormation stack to avoid CDK cross-stack
 * circular dependency issues that arise when:
 * - VectorStoreConstruct needs Lambda IAM role ARNs (for AOSS data access policy)
 * - Lambda constructs need the collection endpoint (env var)
 * - S3 event notifications need the Lambda ARN (from within S3 bucket's stack)
 *
 * Cross-stack dependency resolution:
 * We use a deterministic role name pattern to compute the IAM role ARN as a
 * plain string BEFORE creating either VectorStoreConstruct or the IAM roles.
 * This lets us pass the ARN to VectorStoreConstruct without a CDK token
 * dependency, breaking the potential cycle.
 */
export class RagCdkStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const environment = 'dev';
    const project = 'rag-cdk';

    // Apply tags to all resources created under this scope
    cdk.Tags.of(this).add('Project', project);
    cdk.Tags.of(this).add('Environment', environment);

    // ── Deterministic role names ─────────────────────────────────────────────────
    // Using a fixed, predictable naming scheme lets us compute the IAM role ARN
    // as a plain string (not a CDK token). This allows VectorStoreConstruct to
    // use these ARNs in the AOSS data access policy before the actual IAM Role
    // resources are created, breaking the dependency cycle.
    const ingestRoleName = `rag-ingest-lambda-role-${this.region}`;
    const queryRoleName = `rag-query-lambda-role-${this.region}`;

    // Plain string ARN (not a CDK Fn::GetAtt token) — safe to use before role creation
    const ingestRoleArn = `arn:aws:iam::${this.account}:role/${ingestRoleName}`;
    const queryRoleArn = `arn:aws:iam::${this.account}:role/${queryRoleName}`;

    // ── Storage ──────────────────────────────────────────────────────────────────
    const storage = new StorageConstruct(this, 'Storage', {
      account: this.account,
      region: this.region,
    });

    // ── Vector Store ─────────────────────────────────────────────────────────────
    // Receives plain-string role ARNs to avoid token-based circular dependencies.
    const vectorStore = new VectorStoreConstruct(this, 'VectorStore', {
      ingestRoleArn,
      queryRoleArn,
    });

    // ── IAM Roles ────────────────────────────────────────────────────────────────
    // Created after VectorStoreConstruct (which uses their ARNs as plain strings).
    // Placed here so they live in the same stack as IngestConstruct and
    // QueryConstruct, making all role + Lambda + S3 notification resources
    // colocated in this single stack.

    const ingestRole = new iam.Role(this, 'IngestLambdaRole', {
      roleName: ingestRoleName,
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName(
          'service-role/AWSLambdaBasicExecutionRole'
        ),
      ],
      description: 'Execution role for the RAG ingest Lambda',
    });

    const queryRole = new iam.Role(this, 'QueryLambdaRole', {
      roleName: queryRoleName,
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName(
          'service-role/AWSLambdaBasicExecutionRole'
        ),
      ],
      description: 'Execution role for the RAG query Lambda',
    });

    // ── Ingest Lambda ────────────────────────────────────────────────────────────
    const ingest = new IngestConstruct(this, 'Ingest', {
      documentsBucket: storage.bucket,
      opensearchEndpoint: vectorStore.collectionEndpoint,
      collectionArn: vectorStore.collectionArn,
      lambdaRole: ingestRole,
      region: this.region,
      account: this.account,
    });

    // ── Query Lambda + API Gateway ───────────────────────────────────────────────
    const query = new QueryConstruct(this, 'Query', {
      opensearchEndpoint: vectorStore.collectionEndpoint,
      collectionArn: vectorStore.collectionArn,
      lambdaRole: queryRole,
      region: this.region,
      account: this.account,
    });

    // ── CloudFormation outputs ───────────────────────────────────────────────────
    new cdk.CfnOutput(this, 'DocumentsBucketName', {
      value: storage.bucket.bucketName,
      description: 'Upload .md and .pdf files here to trigger ingestion',
    });

    new cdk.CfnOutput(this, 'DocumentsBucketArn', {
      value: storage.bucket.bucketArn,
      description: 'ARN of the RAG documents S3 bucket',
    });

    new cdk.CfnOutput(this, 'OpenSearchEndpoint', {
      value: vectorStore.collectionEndpoint,
      description: 'OpenSearch Serverless collection endpoint',
    });

    new cdk.CfnOutput(this, 'OpenSearchCollectionArn', {
      value: vectorStore.collectionArn,
      description: 'ARN of the OpenSearch Serverless collection',
    });

    new cdk.CfnOutput(this, 'IngestFunctionArn', {
      value: ingest.lambdaFunction.functionArn,
      description: 'ARN of the ingest Lambda function',
    });

    new cdk.CfnOutput(this, 'QueryApiUrl', {
      value: query.apiUrl,
      description: 'Base URL for the RAG chatbot API',
    });

    new cdk.CfnOutput(this, 'QueryEndpoint', {
      value: `${query.apiUrl}/query`,
      description: 'Full URL for POST /query requests',
    });
  }
}

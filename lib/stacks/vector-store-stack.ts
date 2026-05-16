import * as cdk from 'aws-cdk-lib';
import * as opensearchserverless from 'aws-cdk-lib/aws-opensearchserverless';
import { Construct } from 'constructs';

export interface VectorStoreConstructProps {
  /** IAM role ARN for the ingest Lambda - gets data access permissions. */
  ingestRoleArn: string;
  /** IAM role ARN for the query Lambda - gets data access permissions. */
  queryRoleArn: string;
  /** Name of the collection. Defaults to "rag-vector-store". */
  collectionName?: string;
}

/**
 * VectorStoreConstruct provisions an Amazon OpenSearch Serverless collection
 * of type VECTORSEARCH, along with the required security and access policies.
 *
 * Resources:
 * - Encryption policy (AWS owned key)
 * - Network policy (public access)
 * - Data access policy (ingest + query roles)
 * - OpenSearch Serverless collection
 */
export class VectorStoreConstruct extends Construct {
  /** The endpoint URL of the OpenSearch Serverless collection (https://...). */
  public readonly collectionEndpoint: string;

  /** The ARN of the collection. */
  public readonly collectionArn: string;

  /** The name of the collection. */
  public readonly collectionName: string;

  constructor(scope: Construct, id: string, props: VectorStoreConstructProps) {
    super(scope, id);

    const collectionName = props.collectionName ?? 'rag-vector-store';
    this.collectionName = collectionName;

    // Encryption policy: use AWS owned key (simplest, no cost overhead)
    const encryptionPolicy = new opensearchserverless.CfnSecurityPolicy(
      this,
      'EncryptionPolicy',
      {
        name: `${collectionName}-enc`,
        type: 'encryption',
        policy: JSON.stringify({
          Rules: [
            {
              ResourceType: 'collection',
              Resource: [`collection/${collectionName}`],
            },
          ],
          AWSOwnedKey: true,
        }),
      }
    );

    // Network policy: public access (simplest for dev; switch to VPC for prod)
    const networkPolicy = new opensearchserverless.CfnSecurityPolicy(
      this,
      'NetworkPolicy',
      {
        name: `${collectionName}-net`,
        type: 'network',
        policy: JSON.stringify([
          {
            Rules: [
              {
                ResourceType: 'collection',
                Resource: [`collection/${collectionName}`],
              },
              {
                ResourceType: 'dashboard',
                Resource: [`collection/${collectionName}`],
              },
            ],
            AllowFromPublic: true,
          },
        ]),
      }
    );

    // Data access policy: grant ingest and query Lambda roles full CRUD access
    const dataAccessPolicy = new opensearchserverless.CfnAccessPolicy(
      this,
      'DataAccessPolicy',
      {
        name: `${collectionName}-access`,
        type: 'data',
        policy: JSON.stringify([
          {
            Rules: [
              {
                ResourceType: 'collection',
                Resource: [`collection/${collectionName}`],
                Permission: [
                  'aoss:CreateCollectionItems',
                  'aoss:DeleteCollectionItems',
                  'aoss:UpdateCollectionItems',
                  'aoss:DescribeCollectionItems',
                ],
              },
              {
                ResourceType: 'index',
                Resource: [`index/${collectionName}/*`],
                Permission: [
                  'aoss:CreateIndex',
                  'aoss:DeleteIndex',
                  'aoss:UpdateIndex',
                  'aoss:DescribeIndex',
                  'aoss:ReadDocument',
                  'aoss:WriteDocument',
                ],
              },
            ],
            Principal: [props.ingestRoleArn, props.queryRoleArn],
          },
        ]),
      }
    );

    // The collection itself
    const collection = new opensearchserverless.CfnCollection(this, 'Collection', {
      name: collectionName,
      type: 'VECTORSEARCH',
      description: 'RAG vector store - stores document embeddings for semantic search',
    });

    // Policies must exist before the collection can be created
    collection.addDependency(encryptionPolicy);
    collection.addDependency(networkPolicy);
    collection.addDependency(dataAccessPolicy);

    collection.applyRemovalPolicy(cdk.RemovalPolicy.DESTROY);

    this.collectionEndpoint = collection.attrCollectionEndpoint;
    this.collectionArn = collection.attrArn;
  }
}

// ── Legacy Stack wrapper for standalone deployment ────────────────────────────

export interface VectorStoreStackProps extends cdk.StackProps {
  ingestRoleArn: string;
  queryRoleArn: string;
  collectionName?: string;
}

/**
 * VectorStoreStack wraps VectorStoreConstruct as a deployable CloudFormation stack.
 * For use when deploying the vector store independently of the full RAG system.
 */
export class VectorStoreStack extends cdk.Stack {
  public readonly collectionEndpoint: string;
  public readonly collectionArn: string;
  public readonly collectionName: string;

  constructor(scope: Construct, id: string, props: VectorStoreStackProps) {
    super(scope, id, props);

    const construct = new VectorStoreConstruct(this, 'VectorStore', {
      ingestRoleArn: props.ingestRoleArn,
      queryRoleArn: props.queryRoleArn,
      collectionName: props.collectionName,
    });

    this.collectionEndpoint = construct.collectionEndpoint;
    this.collectionArn = construct.collectionArn;
    this.collectionName = construct.collectionName;

    new cdk.CfnOutput(this, 'CollectionEndpoint', {
      value: construct.collectionEndpoint,
      exportName: `${this.stackName}-CollectionEndpoint`,
      description: 'OpenSearch Serverless collection endpoint',
    });

    new cdk.CfnOutput(this, 'CollectionArn', {
      value: construct.collectionArn,
      exportName: `${this.stackName}-CollectionArn`,
      description: 'OpenSearch Serverless collection ARN',
    });
  }
}

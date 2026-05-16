import * as cdk from 'aws-cdk-lib';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { Construct } from 'constructs';

export interface StorageConstructProps {
  /** Optional prefix for the bucket name. Defaults to "rag-documents". */
  bucketNamePrefix?: string;
  /** AWS account ID (used to build the bucket name). */
  account: string;
  /** AWS region (used to build the bucket name). */
  region: string;
}

/**
 * StorageConstruct provisions the S3 bucket used to store source documents
 * (markdown and PDF files) for the RAG pipeline.
 *
 * Resources:
 * - S3 bucket: versioned, SSE-S3 encrypted, all public access blocked.
 * - Lifecycle rule: transition objects to Infrequent Access after 90 days.
 */
export class StorageConstruct extends Construct {
  /** The S3 bucket where documents are stored. */
  public readonly bucket: s3.Bucket;

  constructor(scope: Construct, id: string, props: StorageConstructProps) {
    super(scope, id);

    const prefix = props.bucketNamePrefix ?? 'rag-documents';

    this.bucket = new s3.Bucket(this, 'DocumentsBucket', {
      bucketName: `${prefix}-${props.account}-${props.region}`,
      versioned: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      lifecycleRules: [
        {
          id: 'transition-to-ia',
          enabled: true,
          transitions: [
            {
              storageClass: s3.StorageClass.INFREQUENT_ACCESS,
              transitionAfter: cdk.Duration.days(90),
            },
          ],
        },
      ],
    });
  }
}

// ── Legacy Stack wrapper for standalone deployment ────────────────────────────
// Kept for backwards compatibility and for teams that want to deploy StorageStack
// independently. When used from RagCdkStack, StorageConstruct is used directly.

export interface StorageStackProps extends cdk.StackProps {
  bucketNamePrefix?: string;
}

/**
 * StorageStack wraps StorageConstruct as a deployable CloudFormation stack.
 * For use when deploying storage independently of the full RAG system.
 */
export class StorageStack extends cdk.Stack {
  public readonly bucket: s3.Bucket;
  public readonly bucketArn: string;
  public readonly bucketName: string;

  constructor(scope: Construct, id: string, props: StorageStackProps = {}) {
    super(scope, id, props);

    const construct = new StorageConstruct(this, 'Storage', {
      bucketNamePrefix: props.bucketNamePrefix,
      account: this.account,
      region: this.region,
    });

    this.bucket = construct.bucket;
    this.bucketArn = construct.bucket.bucketArn;
    this.bucketName = construct.bucket.bucketName;

    new cdk.CfnOutput(this, 'DocumentsBucketArn', {
      value: this.bucket.bucketArn,
      exportName: `${this.stackName}-BucketArn`,
      description: 'ARN of the RAG documents S3 bucket',
    });

    new cdk.CfnOutput(this, 'DocumentsBucketName', {
      value: this.bucket.bucketName,
      exportName: `${this.stackName}-BucketName`,
      description: 'Name of the RAG documents S3 bucket',
    });
  }
}

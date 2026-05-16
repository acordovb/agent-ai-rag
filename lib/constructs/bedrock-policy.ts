import * as iam from 'aws-cdk-lib/aws-iam';

/**
 * Creates an IAM PolicyStatement granting bedrock:InvokeModel on specific model ARNs.
 *
 * @param modelArns - Array of Bedrock model ARNs to allow invocation on.
 * @returns IAM PolicyStatement allowing InvokeModel on the specified ARNs.
 */
export function createBedrockInvokePolicy(modelArns: string[]): iam.PolicyStatement {
  return new iam.PolicyStatement({
    effect: iam.Effect.ALLOW,
    actions: ['bedrock:InvokeModel'],
    resources: modelArns,
  });
}

/**
 * Builds the ARN(s) for a Bedrock model or cross-region inference profile.
 *
 * Cross-region inference profiles (prefixed with "us.", "eu.", "ap.") require
 * permissions on BOTH the inference-profile ARN and the underlying foundation-model
 * ARN (with wildcard region), because Bedrock evaluates both during authorization.
 *
 * @param modelId - The Bedrock model ID or inference profile ID.
 * @param region - AWS region where the Lambda runs.
 * @param account - AWS account ID.
 * @returns One or two ARNs that must all be granted InvokeModel.
 */
export function bedrockModelArns(modelId: string, region: string, account: string): string[] {
  const isInferenceProfile = /^(us|eu|ap)\./.test(modelId);
  if (isInferenceProfile) {
    // Strip the regional prefix to get the base foundation model ID
    const baseModelId = modelId.replace(/^(us|eu|ap)\./, '');
    return [
      // The inference profile itself
      `arn:aws:bedrock:${region}:${account}:inference-profile/${modelId}`,
      // The underlying foundation model in any region (wildcard required by Bedrock)
      `arn:aws:bedrock:*::foundation-model/${baseModelId}`,
    ];
  }
  return [`arn:aws:bedrock:${region}::foundation-model/${modelId}`];
}

/** @deprecated Use bedrockModelArns (returns array). Kept for compatibility. */
export function bedrockModelArn(modelId: string, region: string, account: string): string {
  return bedrockModelArns(modelId, region, account)[0];
}

/**
 * Creates an IAM PolicyStatement granting aoss:APIAccessAll for OpenSearch Serverless.
 *
 * @param collectionArn - The ARN of the OpenSearch Serverless collection.
 * @returns IAM PolicyStatement allowing OpenSearch Serverless API access.
 */
export function createAossApiAccessPolicy(collectionArn: string): iam.PolicyStatement {
  return new iam.PolicyStatement({
    effect: iam.Effect.ALLOW,
    actions: ['aoss:APIAccessAll'],
    resources: [collectionArn],
  });
}

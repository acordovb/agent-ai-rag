#!/usr/bin/env node
import 'source-map-support/register';
import * as cdk from 'aws-cdk-lib';
import { RagCdkStack } from '../lib/rag-cdk-stack';

const app = new cdk.App();

new RagCdkStack(app, 'RagCdkStack', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION,
  },
  description: 'RAG Chatbot - Root Stack orchestrating all nested stacks',
});

app.synth();

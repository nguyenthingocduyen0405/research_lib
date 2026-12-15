import {
  S3Client,
  CreateBucketCommand,
  HeadBucketCommand,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { env } from '../config/env.js';

export const s3Client = new S3Client({
  region: env.minioRegion,
  endpoint: env.minioEndpoint,
  forcePathStyle: true,
  credentials: {
    accessKeyId: env.minioAccessKey,
    secretAccessKey: env.minioSecretKey,
  },
});

let bucketReady = false;

export async function ensureBucket() {
  if (bucketReady) return;
  try {
    await s3Client.send(new HeadBucketCommand({ Bucket: env.minioBucket }));
    bucketReady = true;
  } catch {
    try {
      await s3Client.send(new CreateBucketCommand({ Bucket: env.minioBucket }));
      bucketReady = true;
    } catch (err) {
      if (err?.name === 'BucketAlreadyOwnedByYou' || err?.name === 'BucketAlreadyExists') {
        bucketReady = true;
        return;
      }
      throw err;
    }
  }
}

export async function uploadPdfObject(key, buffer, metadata = {}) {
  await ensureBucket();
  await s3Client.send(
    new PutObjectCommand({
      Bucket: env.minioBucket,
      Key: key,
      Body: buffer,
      ContentType: 'application/pdf',
      Metadata: metadata,
    })
  );
  return { bucket: env.minioBucket, key };
}

export async function headPdfObject(key) {
  try {
    const res = await s3Client.send(
      new HeadObjectCommand({
        Bucket: env.minioBucket,
        Key: key,
      })
    );
    return {
      exists: true,
      contentLength: Number(res.ContentLength || 0),
      contentType: res.ContentType,
    };
  } catch (err) {
    if (err?.$metadata?.httpStatusCode === 404 || err?.name === 'NotFound') {
      return { exists: false };
    }
    throw err;
  }
}

export async function getPdfBuffer(key) {
  const res = await s3Client.send(
    new GetObjectCommand({
      Bucket: env.minioBucket,
      Key: key,
    })
  );
  const chunks = [];
  for await (const chunk of res.Body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function getPdfStream(key) {
  const res = await s3Client.send(
    new GetObjectCommand({
      Bucket: env.minioBucket,
      Key: key,
    })
  );
  return {
    stream: res.Body,
    contentLength: res.ContentLength,
    contentType: res.ContentType || 'application/pdf',
  };
}

export async function deletePdfObject(key) {
  try {
    await s3Client.send(
      new DeleteObjectCommand({
        Bucket: env.minioBucket,
        Key: key,
      })
    );
    return true;
  } catch (err) {
    if (err?.$metadata?.httpStatusCode === 404 || err?.name === 'NotFound') {
      return false;
    }
    throw err;
  }
}

export async function listAllObjects(prefix = '') {
  await ensureBucket();
  const objects = [];
  let continuationToken;
  do {
    const res = await s3Client.send(
      new ListObjectsV2Command({
        Bucket: env.minioBucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      })
    );
    for (const item of res.Contents || []) {
      objects.push({
        key: item.Key,
        size: Number(item.Size || 0),
        lastModified: item.LastModified,
      });
    }
    continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (continuationToken);
  return objects;
}

export async function checkMinioHealth() {
  await ensureBucket();
  return true;
}

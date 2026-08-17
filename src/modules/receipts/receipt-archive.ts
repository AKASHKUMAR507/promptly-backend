import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { env, features } from '@config/env';
import { logger } from '@platform/logging/logger';

/**
 * Long-term storage for issued receipts.
 *
 * Archiving is **durability, not correctness**. Every PDF is reproducible from
 * the receipt record on demand — `renderReceiptPdf` is deterministic and takes
 * no input the database does not hold — so a deployment with no S3 bucket still
 * serves every receipt correctly, for as long as the database exists. What S3
 * buys is the seven-year retention story with Object Lock, which the database's
 * backup policy does not provide.
 *
 * That is why the bucket is optional configuration: an archive failure is
 * logged and the buyer's receipt still arrives.
 */
let client: S3Client | null = null;

function s3(): S3Client {
  client ??= new S3Client({ region: env.AWS_REGION });
  return client;
}

export function receiptKey(number: string, issuedAt: Date): string {
  return `receipts/${String(issuedAt.getUTCFullYear())}/${number}.pdf`;
}

/** Returns the stored key, or null when archiving is not configured or failed. */
export async function archive(
  number: string,
  issuedAt: Date,
  pdf: Buffer,
): Promise<string | null> {
  if (!features.receiptArchive) return null;

  const key = receiptKey(number, issuedAt);
  try {
    await s3().send(
      new PutObjectCommand({
        Bucket: env.S3_BUCKET_RECEIPTS,
        Key: key,
        Body: pdf,
        ContentType: 'application/pdf',
        ServerSideEncryption: 'AES256',
      }),
    );
    return key;
  } catch (cause) {
    logger.error({ err: cause, number }, 'receipt archive failed; the receipt is still served');
    return null;
  }
}

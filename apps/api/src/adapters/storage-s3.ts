import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import type { StoragePort } from "../ports/storage.js";

/** Connection settings of an S3-compatible bucket chosen by the self-hoster. */
export interface S3StorageConfig {
  /** Endpoint URL, e.g. `http://minio:9000`. Requests go only here. */
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Path-style addressing (`endpoint/bucket/key`), which MinIO and most self-hosted stores need. */
  forcePathStyle: boolean;
}

/**
 * Builds a client that talks only to the configured endpoint with the given
 * keys. Explicit credentials keep the SDK away from its default provider
 * chain (instance metadata, shared config files), and checksums are sent
 * only when an operation requires them, which S3-compatible stores that do
 * not implement the newer checksum headers accept.
 */
export function createS3Client(config: S3StorageConfig): S3Client {
  return new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    maxAttempts: 3,
  });
}

/**
 * DOC-004 S3-compatible driver. It stores whatever bytes it is given: the
 * documents routes envelope-encrypt files before `put`, so the bucket only
 * ever holds ciphertext, exactly as on the local driver.
 */
export class S3StorageAdapter implements StoragePort {
  constructor(
    private readonly client: S3Client,
    private readonly bucket: string,
  ) {}

  static fromConfig(config: S3StorageConfig): S3StorageAdapter {
    return new S3StorageAdapter(createS3Client(config), config.bucket);
  }

  /**
   * Keys embed request data (sanitized filenames). The same keys must work
   * on the local driver, so the same shapes are refused here: empty, NUL,
   * absolute, or with `.`/`..` segments.
   */
  private checkKey(key: string): string {
    const segments = key.split("/");
    if (
      key === "" ||
      key.includes("\0") ||
      key.startsWith("/") ||
      segments.some((s) => s === "" || s === "." || s === "..")
    ) {
      throw new Error("Invalid storage key");
    }
    return key;
  }

  async put(key: string, data: Buffer, contentType: string): Promise<string> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.checkKey(key),
        Body: data,
        ContentType: contentType,
        ContentLength: data.length,
      }),
    );
    return key;
  }

  async get(key: string): Promise<Buffer | null> {
    try {
      const out = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: this.checkKey(key) }),
      );
      if (!out.Body) return null;
      return Buffer.from(await out.Body.transformToByteArray());
    } catch (err) {
      if (isMissingObject(err)) return null;
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    // S3 DeleteObject succeeds for a missing key, like the local driver.
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: this.checkKey(key) }),
    );
  }

  /**
   * Throws when the bucket is missing or the keys cannot reach it, so the API
   * refuses to start instead of failing on the first upload.
   */
  async assertReachable(): Promise<void> {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
  }
}

// Only a missing object maps to null; a missing bucket or a refused key
// is a deployment error and must surface, not read as "no file".
function isMissingObject(err: unknown): boolean {
  return (
    err instanceof NoSuchKey ||
    (err instanceof S3ServiceException && err.name === "NoSuchKey")
  );
}

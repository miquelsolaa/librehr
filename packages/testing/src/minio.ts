import { GenericContainer, Wait } from "testcontainers";

// The same image and digest as infra/compose/docker-compose.dev.yml, so the
// tests run against the store developers use locally.
const MINIO_IMAGE =
  "cgr.dev/chainguard/minio@sha256:db3f583fa49121942168bd6383a773b2cde3384c9a99bf7193560b9a0f3a28fd";
const MINIO_PORT = 9000;

// Throwaway test credentials for a container that only lives for one suite.
export const MINIO_TEST_ACCESS_KEY = "librehr_minio_test";
export const MINIO_TEST_SECRET_KEY = "librehr_minio_test_secret";

/** An S3-compatible MinIO server in its own container. */
export interface TestObjectStore {
  /** `http://host:port` of the S3 API. */
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  close: () => Promise<void>;
}

/**
 * Starts MinIO for S3 storage tests (DOC-004). Resolves to null when Docker is
 * unavailable, like `getTestDatabase`; the suite decides whether to fail.
 */
export async function startTestObjectStore(): Promise<TestObjectStore | null> {
  try {
    const container = await new GenericContainer(MINIO_IMAGE)
      .withCommand(["server", "/data"])
      .withEnvironment({
        MINIO_ROOT_USER: MINIO_TEST_ACCESS_KEY,
        MINIO_ROOT_PASSWORD: MINIO_TEST_SECRET_KEY,
      })
      .withExposedPorts(MINIO_PORT)
      .withWaitStrategy(
        Wait.forHttp("/minio/health/live", MINIO_PORT).forStatusCode(200),
      )
      .start();
    return {
      endpoint: `http://${container.getHost()}:${container.getMappedPort(MINIO_PORT)}`,
      accessKeyId: MINIO_TEST_ACCESS_KEY,
      secretAccessKey: MINIO_TEST_SECRET_KEY,
      close: async () => {
        await container.stop();
      },
    };
  } catch (err) {
    process.stderr.write(`MinIO testcontainer unavailable: ${String(err)}\n`);
    return null;
  }
}

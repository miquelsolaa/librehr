/**
 * Setup token for test apps that run the first-run wizard (ORG-001): pass
 * it as `setupToken` to createApp and send `setupTokenHeaders` with the
 * request. Generated for tests only.
 */
export const TEST_SETUP_TOKEN = "test-only-setup-token-0123456789abcdef";

export const setupTokenHeaders = { "X-Setup-Token": TEST_SETUP_TOKEN };

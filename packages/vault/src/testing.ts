/**
 * Test support only. A keyring over chosen master-key bytes lets other packages run a
 * real Safe in their tests, and `sealForSafe` encrypts a value as the app does; production
 * code never builds a keyring outside the Safe, where the master key stays (ADR 0035).
 */
export { createSafeKeyring } from './safe-keyring.js';
export { sealForSafe } from './safe-import-test-seal.js';

/**
 * Test support only. A keyring over chosen master-key bytes lets other packages run a
 * real Safe in their tests; production code never builds one outside the Safe, where
 * the master key stays (ADR 0035).
 */
export { createSafeKeyring } from './safe-keyring.js';

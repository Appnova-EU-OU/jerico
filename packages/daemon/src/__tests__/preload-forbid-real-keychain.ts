// Runtime guard (SPEC-OPUS 6.3): loaded before every daemon test file via
// packages/daemon/bunfig.toml so unmocked code and inherited child processes
// never reach the real macOS Keychain via the system security binary.
process.env['JERICO_FORBID_REAL_KEYCHAIN'] = '1'

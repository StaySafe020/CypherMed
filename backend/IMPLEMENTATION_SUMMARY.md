# Backend Implementation Status

CypherMed's backend is an experimental Devnet prototype. Use synthetic data only. It is not production-ready and makes no healthcare compliance claim.

## Records API

- Create and update accept client-supplied AES-256-GCM ciphertext plus a base64 nonce and non-secret key reference.
- Plaintext record fields, arbitrary metadata, and encryption keys are rejected.
- The backend hashes ciphertext bytes and stores ciphertext only for new record writes. It does not encrypt or decrypt records.
- Uploaded files must be ciphertext sent as `application/octet-stream`; rejected temporary uploads are removed.
- The backend validates the declared envelope format but cannot prove the payload was encrypted correctly.
- Responses return opaque ciphertext; decrypt only in a trusted client. `decryptionKey` query parameters are rejected.

The web UI encrypts record title and description in the browser with AES-256-GCM. Its key is stored in local storage; recovery, secure sharing, and cross-device access are not implemented. The API cannot verify client encryption. The server may see plaintext if a client sends it. This is a prototype flow, not production end-to-end encryption.

## Other Backend Features

The API also includes patient profiles, access grants and requests, notifications, and audit-event reporting. The audit metrics endpoint reports `securityStatus` as not assessed; it does not certify compliance or guarantee a complete audit trail.

## Legacy Prototype Data

Earlier API versions could write plaintext record JSON and files. Existing database rows and files may still contain plaintext; purge these before reusing a development environment. Never connect this prototype to real patient data.

## Validation

```bash
npm run build
npm test
```

See [API_DOCUMENTATION.md](./API_DOCUMENTATION.md) for the ciphertext-only API contract and [TESTING.md](./TESTING.md) for synthetic-data smoke checks.

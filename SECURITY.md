# Security Policy

## Supported Versions

| Version | Supported |
|---|---|
| main (Devnet prototype) | Development/testing only |
| older branches | No |

CypherMed is an experimental Devnet prototype and has not had a formal third-party security audit. Use synthetic data only; never use real patient data. It is not production-ready and makes no HIPAA, GDPR, NDPR, or other healthcare compliance claim.

## Reporting a Vulnerability

**Please do not open a public GitHub issue for security vulnerabilities.**

This prototype handles healthcare-related metadata. Any vulnerability that could expose data or allow unauthorized record access must be handled privately first.

### How to Report

1. Go to the repository: [https://github.com/StaySafe020/CypherMed](https://github.com/StaySafe020/CypherMed)
2. Open a **private security advisory** via the GitHub Security tab → "Report a vulnerability"
3. Include as much detail as possible (see below)

### What to Include

- A clear description of the vulnerability
- The component affected (smart contract, backend API, frontend, or off-chain encryption)
- Steps to reproduce
- Potential impact (what data or accounts could be affected)
- Any suggested fix if you have one

### What Happens Next

- You will receive acknowledgment within **72 hours**
- We will investigate and keep you updated on progress
- A fix will be developed and tested privately before any public disclosure
- You will be credited in the security advisory unless you prefer to remain anonymous

## Scope

The following are in scope for security reports:

- Smart contract logic (Anchor/Rust programs in `programs/`)
- Backend API security (authentication, authorization, input validation)
- Off-chain encryption implementation (`backend/src/utils/encryption.ts`)
- Access control bypass vulnerabilities
- Privacy leaks (wallet address exposure, patient identity disclosure)
- Emergency access abuse vectors

The following are out of scope:

- Bugs in third-party dependencies (report those upstream)
- Issues that require physical access to a user's device
- Social engineering attacks

## Security Design Principles

- All on-chain instructions validate permissions before execution
- Patient identity uses SHA-256 hashed IDs — raw wallet addresses are never used as lookup keys
- The records API accepts ciphertext and does not receive decryption keys or decrypt records
- The API validates the declared AES-256-GCM envelope shape, but cannot verify that a client encrypted the payload correctly
- The web UI encrypts record title and description in the browser with AES-256-GCM before upload
- The prototype browser key is stored in local storage; key recovery, secure sharing, and cross-device access are not solved
- The server may see plaintext if a client sends it in a request; rejecting known plaintext fields does not undo request receipt
- Browser-side encryption here is not a production end-to-end encryption system; do not send real patient data or keys
- Emergency-access audit events are stored as off-chain backend database records and can be changed or deleted. The backend does not establish an immutable on-chain proof for these events.
- 43 custom error codes enforce strict input validation on all state-changing operations

## Disclosure Policy

We follow responsible disclosure. Once a fix is deployed, we will publish a public security advisory crediting the reporter (with their permission) and documenting the vulnerability and fix.

## Prototype Data Warning

Use synthetic data only. Earlier prototype versions could store plaintext record JSON and files; legacy database rows or upload files may still contain plaintext. Purge old prototype data and upload files before reuse, and do not connect this prototype to real patient data.

The current encryption flow is an experimental demonstration only. Local storage is accessible to same-origin scripts, and a lost browser key makes the record content unrecoverable. No clinical, production, or compliance use is supported.

### Legacy Data Review Before Demo Reuse

This is a read-only checklist; the repository does not automatically purge records or files. Point commands only at a separate local test/demo database, never production:

1. Inspect record metadata for legacy plaintext keys:

   ```sql
   SELECT r."id", r."patientId",
          array_agg(k.key ORDER BY k.key) AS unrecognized_metadata_keys
   FROM "Record" AS r
   CROSS JOIN LATERAL jsonb_object_keys(r."metadata"::jsonb) AS k(key)
   WHERE r."metadata" IS NOT NULL
     AND k.key NOT IN ('encryption', 'encryptedPayload', 'fileInfo', 'deleted', 'deletedAt')
   GROUP BY r."id", r."patientId";
   ```

2. Inventory upload paths without reading file contents:

   ```bash
   find backend/uploads -type f -printf '%p %s bytes\n' 2>/dev/null
   ```

   Compare the inventory with `"Record"."storagePath"` values. Treat files without a known ciphertext envelope or an opaque `.enc` name as unverified, not automatically safe or disposable.

3. Stop the local demo, make a protected backup if retention is required, review candidates with the data owner, and manually remove confirmed synthetic legacy plaintext from the isolated demo database and upload directory. Re-run the read-only queries and verify that the API only returns sanitized metadata. Do not point cleanup tools at production data.

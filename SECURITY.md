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
- Emergency access requires explicit justification and creates a permanent, immutable audit trail
- 43 custom error codes enforce strict input validation on all state-changing operations

## Disclosure Policy

We follow responsible disclosure. Once a fix is deployed, we will publish a public security advisory crediting the reporter (with their permission) and documenting the vulnerability and fix.

## Prototype Data Warning

Use synthetic data only. Earlier prototype versions could store plaintext record JSON and files; legacy database rows or upload files may still contain plaintext. Purge old prototype data and upload files before reuse, and do not connect this prototype to real patient data.

The current encryption flow is an experimental demonstration only. Local storage is accessible to same-origin scripts, and a lost browser key makes the record content unrecoverable. No clinical, production, or compliance use is supported.

# Backend API Smoke Checks

CypherMed is an experimental Devnet prototype. Use synthetic data only. Never submit real patient data, plaintext medical records, or encryption keys. This is not production-ready and makes no healthcare compliance claim.

The web UI encrypts synthetic title and description content in the browser with AES-256-GCM before sending it. Its prototype key is stored in local storage; key recovery, secure sharing, and cross-device access are unsolved. The records API does not encrypt or decrypt records and cannot verify that a client actually encrypted a payload. The server may see plaintext if a client sends it.

## Start the backend

```bash
cd backend
npm run dev
```

Patient registration returns patient details only; the server does not generate encryption keys.

## Verify plaintext rejection

This example uses only a synthetic test value and must return HTTP 400 without creating a record:

```bash
curl -i -X POST http://localhost:3000/api/records \
  -H "Content-Type: application/json" \
  -d '{
    "patientId": "SYNTHETIC_PATIENT_ID",
    "recordType": "General",
    "data": {"note": "synthetic-only rejection test"}
  }'
```

`data`, `metadata`, `originalData`, `encryptionKey`, and unknown fields are also rejected. Do not send decryption keys in query parameters; requests containing `decryptionKey` receive HTTP 400.

## Create a ciphertext record

The web UI performs this encryption for its synthetic demo flow. For direct API smoke checks, encrypt synthetic content in a trusted client before making the request. Send the AES-GCM ciphertext (including its authentication tag) as base64, the 12-byte nonce as base64, and a non-secret key reference:

```bash
curl -i -X POST http://localhost:3000/api/records \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -d '{
    "patientId": "SYNTHETIC_PATIENT_ID",
    "recordType": "General",
    "algorithm": "AES-256-GCM",
    "nonce": "BASE64_12_BYTE_NONCE",
    "keyReference": "synthetic-test-key-reference",
    "encryptedPayload": "BASE64_CIPHERTEXT_WITH_AUTH_TAG"
  }'
```

Replace both base64 placeholders with output from the client encryption flow; they are not valid ciphertext as written. The API stores only the payload, encryption envelope, and its ciphertext hash.

## Upload an encrypted file

The file must already contain ciphertext and use `application/octet-stream`. Do not upload a plaintext medical file:

```bash
curl -i -X POST http://localhost:3000/api/records \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -F "patientId=SYNTHETIC_PATIENT_ID" \
  -F "recordType=LabResult" \
  -F "algorithm=AES-256-GCM" \
  -F "nonce=BASE64_12_BYTE_NONCE" \
  -F "keyReference=synthetic-test-key-reference" \
  -F "file=@SYNTHETIC_CIPHERTEXT_FILE;type=application/octet-stream"
```

Rejected uploads are removed before the request completes. Successful uploads are stored as ciphertext only.

## Retrieve ciphertext

```bash
curl -i \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  "http://localhost:3000/api/records/RECORD_ID?includeFile=true"
```

The response contains opaque ciphertext. Decryption is a client responsibility; the backend has no decryption endpoint.

## Review legacy records and upload files (read-only)

Before reusing an old local demo database, inspect it without deleting anything:

```sql
SELECT r."id", r."patientId",
       array_agg(k.key ORDER BY k.key) AS unrecognized_metadata_keys
FROM "Record" AS r
CROSS JOIN LATERAL jsonb_object_keys(r."metadata"::jsonb) AS k(key)
WHERE r."metadata" IS NOT NULL
  AND k.key NOT IN ('encryption', 'encryptedPayload', 'fileInfo', 'deleted', 'deletedAt')
GROUP BY r."id", r."patientId";
```

List candidate files without opening their contents, and compare them against database `storagePath` values:

```bash
find backend/uploads -type f -printf '%p %s bytes\n' 2>/dev/null
```

Neither query deletes data. Stop the demo and manually review confirmed synthetic legacy plaintext only in the isolated local database/files before any purge. Do not point cleanup work at production. Earlier metadata keys and file extensions cannot prove whether a payload is plaintext or ciphertext.

## Typecheck/build

```bash
cd backend
npm run build
```

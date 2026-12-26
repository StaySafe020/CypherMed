# CypherMed

![CI](https://github.com/StaySafe020/CypherMed/actions/workflows/ci.yml/badge.svg)

CypherMed is an experimental Solana Devnet prototype for demonstrating auditable access to medical-record ciphertext.

## Links

- **Live app:** https://cyphermed.vercel.app
- **Wallet connect:** https://cyphermed.vercel.app/connect
- **API:** https://cyphermed.onrender.com/
- **API health:** https://cyphermed.onrender.com/health
- **Technical docs:** [CYPHERMED_DOCS.md](CYPHERMED_DOCS.md)

## Demo workflow

1. Connect a Solana wallet as a patient.
2. Create or view a medical record.
3. Grant a provider scoped access.
4. Confirm the provider can read the permitted record.
5. Review the audit event.
6. Revoke access and confirm subsequent reads are denied.

The backend enforces access against the active grant at read time. Records are stored off-chain, while access events are designed for auditability.

## Stack

- **Frontend:** Next.js, React, Tailwind CSS, Solana Wallet Adapter
- **Backend:** Node.js, Express, Prisma, PostgreSQL, Socket.IO
- **On-chain:** Anchor and Solana
- **Deployment:** Vercel frontend, Render API, Neon PostgreSQL

## Local development

```bash
# Frontend
cd app
npm install
cp .env.example .env.local
npm run dev

# Backend
cd backend
npm install
cp .env.example .env
npx prisma generate
npx prisma migrate dev
npm run dev
```

Set `NEXT_PUBLIC_API_URL` in `app/.env.local` to the backend URL. For local development, use `http://localhost:3000`.

## Status

This is an experimental Devnet prototype for demonstration and testing only. Use synthetic data only: never submit real patient data. It is not production-ready, has no healthcare compliance certification or compliance claim, and must not be used for clinical care.

The web UI encrypts record title and description in the browser with AES-256-GCM before sending them to the API. Its prototype key is stored in browser local storage; key recovery, secure sharing, and cross-device access are not solved. The API accepts ciphertext and does not decrypt records or receive decryption keys, but cannot verify that a payload was encrypted correctly. The server may see plaintext if a client sends plaintext in a request. This is not end-to-end encryption or suitable for real patient data.

See the [security notes](SECURITY.md) and [technical documentation](CYPHERMED_DOCS.md).

Licensed under the Apache License 2.0.

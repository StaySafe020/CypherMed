"use client";

import { useState, useEffect } from "react";
import { useRouter, useParams } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { useAuthStore } from "@/store/authStore";
import { useUserStore } from "@/store/userStore";
import { getRecordById, type MedicalRecord } from "@/lib/api";
import {
  decryptRecordContent,
  type EncryptedRecordEnvelope,
} from "@/lib/recordEncryption";

function isRecordMetadata(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export default function RecordDetailPage() {
  const router = useRouter();
  const params = useParams();
  const { isAuthenticated, walletAddress } = useAuthStore();
  const { profile } = useUserStore();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [record, setRecord] = useState<MedicalRecord | null>(null);
  const [decryptedContent, setDecryptedContent] = useState<{
    title: string;
    description: string;
  } | null>(null);
  const [decryptError, setDecryptError] = useState<string | null>(null);

  const recordId = params.id as string;
  const workspaceHref =
    profile?.role === "patient" ? "/dashboard/patient" : "/dashboard/provider";

  useEffect(() => {
    if (!isAuthenticated) {
      router.push("/login");
      return;
    }
    if (!walletAddress) return;

    getRecordById(recordId)
      .then((data) => setRecord(data))
      .catch(() => setError("Failed to load record"))
      .finally(() => setLoading(false));
  }, [isAuthenticated, walletAddress, router, recordId]);

  const decryptContent = async () => {
    if (
      !walletAddress ||
      !record ||
      record.patient?.wallet !== walletAddress ||
      !record.metadata
    ) {
      setDecryptError("Only the patient owner can decrypt this record here.");
      return;
    }

    const metadata = record.metadata;
    const encryption = metadata.encryption;
    if (!isRecordMetadata(encryption)) {
      setDecryptError(
        "This record does not contain a supported encrypted payload."
      );
      return;
    }
    const envelope = {
      algorithm: encryption.algorithm,
      nonce: encryption.nonce,
      keyReference: encryption.keyReference,
      encryptedPayload: metadata.encryptedPayload,
    };
    if (
      envelope.algorithm !== "AES-256-GCM" ||
      typeof envelope.nonce !== "string" ||
      envelope.keyReference !== "browser-local-v1" ||
      typeof envelope.encryptedPayload !== "string"
    ) {
      setDecryptError(
        "This record does not contain a supported encrypted payload."
      );
      return;
    }

    try {
      setDecryptError(null);
      setDecryptedContent(
        await decryptRecordContent(walletAddress, {
          algorithm: "AES-256-GCM",
          nonce: envelope.nonce,
          keyReference: "browser-local-v1",
          encryptedPayload: envelope.encryptedPayload,
        } satisfies EncryptedRecordEnvelope)
      );
    } catch {
      setDecryptError(
        "Unable to decrypt this record with this browser's local key."
      );
    }
  };

  return (
    <div className="min-h-screen bg-white">
      {/* Header */}
      <header className="border-b border-gray-200 sticky top-0 bg-white/95 backdrop-blur-sm z-50">
        <div className="max-w-7xl mx-auto px-6 py-4 flex justify-between items-center">
          <Link
            href={workspaceHref}
            className="flex items-center gap-3 hover:opacity-80 transition-opacity"
          >
            <Image
              src="/cyphermed-logo.png"
              alt="CypherMed Logo"
              width={32}
              height={32}
              className="rounded"
            />
            <span className="text-xl font-semibold text-gray-900">
              CypherMed
            </span>
          </Link>
          <div className="flex items-center gap-4">
            <Link
              href="/records"
              className="text-sm font-medium text-gray-600 hover:text-gray-900"
            >
              ← Records
            </Link>
            <Link
              href={workspaceHref}
              className="text-sm font-medium text-blue-700 hover:text-blue-900"
            >
              Workspace
            </Link>
          </div>
        </div>
      </header>

      <div className="max-w-2xl mx-auto px-6 py-16">
        {loading ? (
          <p className="text-center py-12 text-gray-600">Loading record...</p>
        ) : error ? (
          <p className="text-center py-12 text-red-700">{error}</p>
        ) : !record ? (
          <p className="text-center py-12">Record not found</p>
        ) : (
          <>
            {/* Record Header */}
            <div className="border border-gray-200 rounded-lg p-8 mb-8 bg-white">
              <div className="mb-6">
                <h2 className="text-3xl font-semibold text-gray-900">
                  {record.recordType}
                </h2>
                <p className="text-gray-600 mt-2">
                  Created {new Date(record.createdAt).toLocaleString()}
                </p>
                <p className="text-xs text-gray-500 mt-2 break-all">
                  Hash: {record.dataHash}
                </p>
              </div>

              {/* Actions */}
              <div className="flex gap-3 flex-wrap">
                {record.patient?.wallet === walletAddress && (
                  <button
                    onClick={decryptContent}
                    className="px-4 py-2 border border-blue-300 text-blue-700 font-medium rounded-lg hover:bg-blue-50 transition-colors text-sm"
                  >
                    Decrypt in this browser
                  </button>
                )}
                <button className="px-4 py-2 border border-red-300 text-red-700 font-medium rounded-lg hover:bg-red-50 transition-colors text-sm">
                  Delete
                </button>
                <button className="px-4 py-2 border border-gray-300 text-gray-700 font-medium rounded-lg hover:bg-gray-50 transition-colors text-sm">
                  Download
                </button>
              </div>
              {decryptError && (
                <p className="mt-4 text-sm text-red-700">{decryptError}</p>
              )}
            </div>

            {decryptedContent && (
              <div className="border border-gray-200 rounded-lg p-8 mb-8 bg-white">
                <h3 className="font-semibold text-gray-900">
                  {decryptedContent.title}
                </h3>
                <p className="mt-3 whitespace-pre-wrap text-gray-700">
                  {decryptedContent.description}
                </p>
              </div>
            )}

            {/* Access Info */}
            <div className="border border-gray-200 rounded-lg p-8 bg-white">
              <h3 className="font-semibold text-gray-900 mb-4">Access</h3>
              <p className="text-sm text-gray-600 mb-4">
                No one has access to this record yet.
              </p>
              <Link href="/access-requests">
                <button className="text-blue-600 hover:underline font-medium text-sm">
                  Share with provider →
                </button>
              </Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useUserStore } from "@/store/userStore";
import { useWalletAuth } from "@/hooks/useWalletAuth";
import { getAccessRequests, type AccessRequest } from "@/lib/api";

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, React.ReactNode> = {
    grid: (
      <>
        <rect x="3" y="3" width="7" height="7" rx="1" />
        <rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" />
        <rect x="14" y="14" width="7" height="7" rx="1" />
      </>
    ),
    users: (
      <>
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
      </>
    ),
    key: (
      <>
        <circle cx="8" cy="15" r="4" />
        <path d="m11 12 8-8M16 5l3 3M14 7l3 3" />
      </>
    ),
    file: (
      <>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6M8 13h8M8 17h5" />
      </>
    ),
    bell: (
      <>
        <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />
      </>
    ),
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name]}
    </svg>
  );
}

export default function ProviderDashboard() {
  const { connected, publicKey } = useWallet();
  const { profile } = useUserStore();
  const { logout } = useWalletAuth();
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const router = useRouter();
  const [requests, setRequests] = useState<AccessRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const walletAddress = publicKey?.toBase58();

  useEffect(() => {
    if (!connected || !profile) {
      router.push("/connect");
      return;
    }
    if (profile.role === "patient") {
      router.push("/dashboard/patient");
      return;
    }
    if (!walletAddress) return;
    getAccessRequests(walletAddress)
      .then(setRequests)
      .catch(() => setError("We could not load your provider workspace."))
      .finally(() => setLoading(false));
  }, [connected, profile, router, walletAddress]);

  if (!profile) return null;
  const pending = profile.verificationStatus === "pending";
  const shortAddress = walletAddress
    ? `${walletAddress.slice(0, 5)}...${walletAddress.slice(-4)}`
    : "";
  const roleLabels: Record<string, string> = {
    doctor: "Doctor",
    nurse: "Nurse",
    hospital_admin: "Hospital admin",
    insurer: "Insurance provider",
  };
  const handleDisconnect = async () => {
    setLogoutError(null);
    const result = await logout();
    if (!result.ok) {
      setLogoutError(result.error);
      return;
    }
    router.replace("/connect");
  };
  const pendingRequests = requests.filter(
    (request) => request.status === "pending"
  );
  const approvedRequests = requests.filter(
    (request) => request.status === "approved"
  );

  return (
    <div className="app-grid min-h-screen lg:flex">
      <aside className="hidden w-64 shrink-0 border-r border-white/60 bg-white/55 px-5 py-7 shadow-[18px_0_45px_rgba(27,65,49,0.06)] backdrop-blur-xl lg:flex lg:flex-col">
        <Link
          href="/dashboard/provider"
          className="mb-12 flex items-center gap-3 px-2"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#176b52] text-white">
            <Icon name="key" size={21} />
          </span>
          <span className="text-lg font-bold tracking-tight text-[#17221f]">
            Cypher<span className="text-[#176b52]">Med</span>
          </span>
        </Link>
        <p className="mb-3 px-3 text-[10px] font-bold uppercase tracking-[0.18em] text-[#9aa9a1]">
          Provider workspace
        </p>
        <nav className="space-y-1">
          <Link
            href="/dashboard/provider"
            className="sidebar-link sidebar-link-active"
          >
            <Icon name="grid" />
            Overview
          </Link>
          <Link href="/providers" className="sidebar-link">
            <Icon name="users" />
            My patients
          </Link>
          <Link href="/access-requests" className="sidebar-link">
            <Icon name="key" />
            Access requests
          </Link>
          <Link href="/records" className="sidebar-link">
            <Icon name="file" />
            Accessible records
          </Link>
        </nav>
        <div className="mt-auto glass-sm rounded-2xl p-4">
          <p className="text-sm font-semibold text-[#214d3c]">
            Privacy by default
          </p>
          <p className="mt-1 text-xs leading-5 text-[#668275]">
            Patient access is always scoped, encrypted, and logged.
          </p>
        </div>
      </aside>
      <main className="min-w-0 flex-1">
        <header className="flex items-center justify-between border-b border-white/60 bg-white/55 px-5 py-4 shadow-[0_12px_35px_rgba(27,65,49,0.05)] backdrop-blur-xl sm:px-8">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#8a9b92]">
              Provider workspace
            </p>
            <p className="mt-1 text-sm text-[#53655c]">
              Care coordination, with consent built in
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Link
              href="/notifications"
              aria-label="Notifications"
              className="rounded-xl border border-white/70 bg-white/65 p-2.5 shadow-[0_10px_26px_rgba(27,65,49,0.07)] backdrop-blur-md text-[#607168]"
            >
              <Icon name="bell" />
            </Link>
            <button
              onClick={handleDisconnect}
              aria-label="Disconnect wallet"
              title="Disconnect wallet"
              className="group flex items-center gap-2 rounded-xl border border-white/70 bg-white/65 px-3 py-2 shadow-[0_10px_26px_rgba(27,65,49,0.07)] backdrop-blur-md text-xs font-semibold text-[#53655c] transition-colors duration-200 hover:border-[#efd3c5] hover:text-[#b9592f] focus-visible:border-[#efd3c5] focus-visible:text-[#b9592f]"
            >
              <span className="h-6 w-6 rounded-full bg-[#d9eee0] text-center leading-6 text-[#176b52] transition-colors duration-200 group-hover:bg-[#f8e3d8] group-hover:text-[#b9592f] group-focus-visible:bg-[#f8e3d8] group-focus-visible:text-[#b9592f]">
                {(profile.name || "D").slice(0, 1)}
              </span>
              {/* The address and the label share one grid cell, so the button keeps its width on hover */}
              <span className="hidden sm:inline-grid">
                <span className="col-start-1 row-start-1 transition-opacity duration-200 group-hover:opacity-0 group-focus-visible:opacity-0">
                  {shortAddress}
                </span>
                <span className="col-start-1 row-start-1 text-center opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100">
                  Disconnect
                </span>
              </span>
            </button>
          </div>
        </header>
        {logoutError && (
          <div
            role="alert"
            className="mx-auto mt-4 max-w-[1320px] rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 sm:mx-8 lg:mx-12"
          >
            {logoutError}
          </div>
        )}
        <div className="mx-auto max-w-[1320px] px-5 py-8 sm:px-8 lg:px-12 lg:py-12">
          {pending && (
            <div className="mb-7 rounded-2xl border border-[#f0d6ad] bg-[#fff8ea] p-4 text-sm text-[#805d29]">
              Verification is in progress. Provider access will be available
              after approval.
            </div>
          )}
          <section className="animate-reveal mb-9 flex flex-col justify-between gap-5 md:flex-row md:items-end">
            <div>
              <p className="mb-3 text-sm font-semibold text-[#176b52]">
                {roleLabels[profile.role || "doctor"]}
                {profile.institution ? ` · ${profile.institution}` : ""}
              </p>
              <h1 className="text-3xl font-bold tracking-[-0.04em] text-[#17221f] sm:text-4xl">
                Provider workspace
              </h1>
              <p className="mt-3 max-w-xl text-[15px] leading-7 text-[#6d7d75]">
                Review requests and work only with records patients have shared.
              </p>
            </div>
            <Link
              href="/access-requests"
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#176b52] px-4 py-3 text-sm font-semibold text-white"
            >
              <Icon name="key" size={16} /> Review requests
            </Link>
          </section>
          {error && (
            <div className="mb-6 rounded-xl border border-[#f0c9c0] bg-[#fff3f0] p-4 text-sm text-[#9a4938]">
              {error}
            </div>
          )}
          <section className="mb-8 grid gap-4 sm:grid-cols-3">
            {[
              [requests.length, "My requests"],
              [pendingRequests.length, "Pending requests"],
              [approvedRequests.length, "Approved requests"],
            ].map(([value, label]) => (
              <div key={label as string} className="glass-card rounded-2xl p-5">
                <p className="text-3xl font-bold tracking-[-0.04em] text-[#17221f]">
                  {loading ? "..." : value}
                </p>
                <p className="mt-1 text-sm font-semibold text-[#45564e]">
                  {label}
                </p>
                <p className="mt-2 text-xs text-[#91a098]">
                  Live from your account
                </p>
              </div>
            ))}
          </section>
          <div className="grid gap-6 xl:grid-cols-[1.4fr_0.8fr]">
            <section className="glass-card rounded-2xl p-6 sm:p-7">
              <div className="mb-6 flex items-start justify-between">
                <div>
                  <p className="text-xs font-bold uppercase tracking-[0.15em] text-[#8a9b92]">
                    Needs your attention
                  </p>
                  <h2 className="mt-2 text-xl font-bold text-[#17221f]">
                    Patient requests
                  </h2>
                </div>
                <Link
                  href="/access-requests"
                  className="text-sm font-semibold text-[#176b52]"
                >
                  View all ↗
                </Link>
              </div>
              {loading ? (
                <p className="text-sm text-[#819088]">Loading requests...</p>
              ) : pendingRequests.length === 0 ? (
                <p className="rounded-xl bg-[#f7faf7] p-6 text-sm text-[#819088]">
                  No pending patient requests.
                </p>
              ) : (
                <div className="space-y-3">
                  {pendingRequests.map((request) => (
                    <div
                      key={request.id}
                      className="flex items-center gap-4 rounded-xl border border-[#e6eee8] bg-[#fbfdfb] p-4"
                    >
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#dcebf2] text-sm font-bold text-[#3d7085]">
                        {(
                          request.patient?.name ||
                          request.patient?.wallet ||
                          "P"
                        )
                          .slice(0, 2)
                          .toUpperCase()}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold text-[#263831]">
                          {request.patient?.name || "Patient request"}
                        </p>
                        <p className="mt-1 text-xs text-[#819088]">
                          {request.role} ·{" "}
                          {request.reason || "Access requested"}
                        </p>
                      </div>
                      <span className="text-[11px] text-[#a0ada6]">
                        {new Date(request.requestedAt).toLocaleDateString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
            <section className="rounded-2xl bg-[#17372d] p-6 text-white">
              <p className="text-xs font-bold uppercase tracking-[0.15em] text-[#8bc4a0]">
                Compliance snapshot
              </p>
              <h2 className="mt-2 text-xl font-bold">
                Every view is accountable.
              </h2>
              <p className="mt-4 text-sm leading-6 text-[#aac6b5]">
                CypherMed records access decisions and record views for every
                patient relationship.
              </p>
              <div className="mt-8 border-t border-white/10 pt-4 text-xs text-[#aac6b5]">
                {requests.length} request events loaded from the API
              </div>
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ConvexProviderWithAuth,
  ConvexReactClient,
  useConvexAuth,
  useQuery,
} from "convex/react";
import { RenewalChangeCard } from "@/components/renewal-change-card";
import { EmptyState } from "@/components/empty-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "../../../convex/_generated/api";

const STORAGE_KEY = "betterstripe-renewal-token";
let client: ConvexReactClient | undefined;
/** One extra client per tab, so this identity never mixes with the demo personas. */
const renewalClient = () =>
  (client ??= new ConvexReactClient(import.meta.env.VITE_CONVEX_URL as string));

/** The signed-in link carries the token in the fragment, which is never sent. */
const linkToken = () =>
  new URLSearchParams(location.hash.slice(1)).get("token");

export function RenewalChangeDemo() {
  const [token] = useState(
    () => linkToken() ?? sessionStorage.getItem(STORAGE_KEY),
  );
  // Keep the token for this tab, and out of the address bar and history.
  useEffect(() => {
    if (!token || !linkToken()) return;
    sessionStorage.setItem(STORAGE_KEY, token);
    history.replaceState(
      history.state,
      "",
      location.pathname + location.search,
    );
  }, [token]);
  // Convex signs in again whenever `fetchAccessToken` changes, so it must not.
  const auth = useMemo(
    () => ({
      isLoading: false,
      isAuthenticated: token !== null,
      fetchAccessToken: async () => token,
    }),
    [token],
  );
  const useAuth = useCallback(() => auth, [auth]);
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Change your plan at renewal</h1>
        <p className="text-muted-foreground mt-1">
          Keep your current price until the paid period ends, then move to the
          new one.
        </p>
      </div>
      <ConvexProviderWithAuth client={renewalClient()} useAuth={useAuth}>
        <SignedInRenewals />
      </ConvexProviderWithAuth>
    </div>
  );
}

function SignedInRenewals() {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const changes = useQuery(
    api.renewalChange.queries.list,
    isAuthenticated ? {} : "skip",
  );
  if (!isLoading && !isAuthenticated)
    return (
      <Alert>
        <AlertTitle>Sign in to see your renewal changes</AlertTitle>
        <AlertDescription>
          This page needs a real identity, so the demo personas cannot open it.
          Run <code>pnpm run renewal:offer</code> in the example to create a
          signed-in link.
        </AlertDescription>
      </Alert>
    );
  if (!changes) return <Skeleton className="h-48 w-full" />;
  if (changes.length === 0)
    return <EmptyState>No plan change is available for you.</EmptyState>;
  return changes.map((change) => (
    <RenewalChangeCard key={change.changeId} change={change} />
  ));
}

import { useState } from "react";
import { useAction, useMutation } from "convex/react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatAmount } from "@/lib/format-amount";
import { describeRenewal, type RenewalChange } from "@/lib/renewal-change";
import { api } from "../../convex/_generated/api";

type Terms = NonNullable<RenewalChange["terms"]>;
const dateOf = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(undefined, {
    dateStyle: "long",
    timeZone: "UTC",
  });

function Price({
  heading,
  when,
  terms,
  quantity,
}: {
  heading: string;
  when: string;
  terms: Terms["current"];
  quantity: number;
}) {
  const period =
    terms.intervalCount === 1
      ? terms.interval
      : `${terms.intervalCount} ${terms.interval}s`;
  return (
    <section
      aria-label={heading}
      className="border-border space-y-1 rounded-lg border p-4"
    >
      <h3 className="text-muted-foreground text-sm font-medium">{heading}</h3>
      <p className="text-lg font-semibold">{terms.label}</p>
      <p>
        {terms.unitAmount === null
          ? "Custom price"
          : `${formatAmount(terms.unitAmount * quantity, terms.currency)} / ${period}`}
      </p>
      <p className="text-muted-foreground text-sm">{when}</p>
    </section>
  );
}

const badgeVariant = {
  neutral: "outline",
  progress: "secondary",
  success: "default",
  problem: "destructive",
} as const;

export function RenewalChangeCard({ change }: { change: RenewalChange }) {
  const { changeId, terms, approval, attachment } = change;
  const review = useAction(api.renewalChange.actions.review);
  const schedule = useAction(api.renewalChange.actions.schedule);
  const check = useAction(api.renewalChange.actions.check);
  const approve = useMutation(api.renewalChange.mutations.approve);
  const withdraw = useMutation(api.renewalChange.mutations.withdraw);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const state = describeRenewal(change);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setFailed(false);
    try {
      await work();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const started = change.schedulingStartedAt !== null;
  const approved = approval !== null && !approval.withdrawn;
  const effective = state.billing === "target";
  const finished = attachment?.outcome && !state.mayReview;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          Subscription change{" "}
          <Badge variant={badgeVariant[state.tone]} role="status">
            {state.label}
          </Badge>
        </CardTitle>
        <CardDescription>{state.detail}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          {terms && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Price
                heading={effective ? "Previous price" : "Current price"}
                when={`${effective ? "Ended" : "Paid until"} ${dateOf(terms.periodEnd)}`}
                terms={terms.current}
                quantity={terms.quantity}
              />
              <Price
                heading={effective ? "Current price" : "New price"}
                when={`${effective ? "Started" : "Starts"} ${dateOf(terms.periodEnd)}`}
                terms={terms.target}
                quantity={terms.quantity}
              />
            </div>
          )}
          {failed && (
            <Alert variant="destructive">
              <AlertDescription>
                That step did not finish. The state above is the last one we
                recorded.
              </AlertDescription>
            </Alert>
          )}
          <div className="flex flex-wrap gap-2">
            {state.mayReview && (
              <Button
                variant={terms ? "outline" : "default"}
                disabled={busy}
                onClick={() => run(() => review({ changeId }))}
              >
                {terms ? "Reload terms" : "Review terms"}
              </Button>
            )}
            {terms && !started && !approved && (
              <Button
                disabled={busy}
                onClick={() =>
                  run(() => approve({ changeId, reviewedAt: terms.reviewedAt }))
                }
              >
                Approve these terms
              </Button>
            )}
            {approved && !started && (
              <Button
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await schedule({ changeId });
                    await check({ changeId }).catch(() => null);
                  })
                }
              >
                Schedule the change
              </Button>
            )}
            {/* Stays available while scheduling: it stops steps not yet started. */}
            {approved && !finished && (
              <Button
                variant="outline"
                onClick={() => void withdraw({ changeId }).catch(() => null)}
              >
                Withdraw approval
              </Button>
            )}
            {attachment && !state.mayReview && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => run(() => check({ changeId }))}
              >
                Check with Stripe
              </Button>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

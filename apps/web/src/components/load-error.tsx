"use client";

import { Button } from "@librehr/ui";

export interface LoadErrorProps {
  message: string;
  retryLabel: string;
  onRetry: () => void;
}

/**
 * Inline replacement for a list that failed to load. A failed request must
 * never render as an empty list: "nothing here" and "we could not ask" lead
 * people to different decisions.
 */
export function LoadError({ message, retryLabel, onRetry }: LoadErrorProps) {
  return (
    <div role="alert" className="space-y-3 p-8 text-center text-sm">
      <p className="text-foreground">{message}</p>
      <Button variant="outline" onClick={onRetry}>
        {retryLabel}
      </Button>
    </div>
  );
}

"use client";

// Create-webhook dialog; owns the form fields so the page keeps only the list.
import * as React from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import {
  Button,
  Input,
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@librehr/ui";
import {
  WEBHOOK_SUBSCRIBABLE_EVENTS,
  type WebhookSubscribableEvent,
} from "@librehr/contracts";
import { WEBHOOK_EVENT_LABEL_KEYS } from "./event-labels";

const AVAILABLE_EVENTS = WEBHOOK_SUBSCRIBABLE_EVENTS;
const DEFAULT_EVENTS: WebhookSubscribableEvent[] = [
  "employee.created",
  "leave.approved",
];

export interface NewWebhookInput {
  name: string;
  url: string;
  events: WebhookSubscribableEvent[];
}

export function CreateWebhookDialog({
  open,
  onOpenChange,
  actionError,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actionError: boolean;
  /** Resolves true when the webhook was created. */
  onCreate: (input: NewWebhookInput) => Promise<boolean>;
}) {
  const t = useTranslations("webhooks");
  const tCommon = useTranslations("common");
  const tSettings = useTranslations("settings");
  const [name, setName] = React.useState("");
  const [url, setUrl] = React.useState("");
  const [selectedEvents, setSelectedEvents] =
    React.useState<WebhookSubscribableEvent[]>(DEFAULT_EVENTS);
  const [submitting, setSubmitting] = React.useState(false);

  const toggleEvent = (ev: WebhookSubscribableEvent) => {
    setSelectedEvents((prev) =>
      prev.includes(ev) ? prev.filter((e) => e !== ev) : [...prev, ev],
    );
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name || !url || selectedEvents.length === 0) return;

    setSubmitting(true);
    try {
      const created = await onCreate({ name, url, events: selectedEvents });
      if (created) {
        setName("");
        setUrl("");
        setSelectedEvents(DEFAULT_EVENTS);
        onOpenChange(false);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button className="flex items-center gap-2">
          <Plus className="h-4 w-4" />
          {t("newWebhook")}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("newWebhook")}</DialogTitle>
          <DialogDescription>{t("createDescription")}</DialogDescription>
        </DialogHeader>

        <form onSubmit={handleCreate} className="space-y-4">
          {actionError && (
            <p role="alert" className="text-sm text-danger">
              {tSettings("actionError")}
            </p>
          )}
          <div className="space-y-2">
            <label
              htmlFor="webhook-name"
              className="text-sm font-medium text-foreground"
            >
              {t("name")}
            </label>
            <Input
              id="webhook-name"
              required
              placeholder={t("namePlaceholder")}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="space-y-2">
            <label
              htmlFor="webhook-url"
              className="text-sm font-medium text-foreground"
            >
              {t("url")}
            </label>
            <Input
              id="webhook-url"
              required
              type="url"
              placeholder="https://api.example.com/webhooks"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>

          <div className="space-y-2">
            <span
              id="webhook-events-label"
              className="text-sm font-medium text-foreground"
            >
              {t("events")}
            </span>
            <div
              role="group"
              aria-labelledby="webhook-events-label"
              className="grid grid-cols-2 gap-2 border border-border rounded-input p-3 max-h-48 overflow-y-auto"
            >
              {AVAILABLE_EVENTS.map((ev) => {
                const checked = selectedEvents.includes(ev);
                return (
                  <label
                    key={ev}
                    className="flex items-center gap-2 text-xs text-foreground cursor-pointer hover:text-primary transition-colors"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleEvent(ev)}
                      className="rounded-sm border-border text-primary focus:ring-primary"
                    />
                    <span className="flex flex-col">
                      <span>{t(WEBHOOK_EVENT_LABEL_KEYS[ev])}</span>
                      <span className="font-mono text-xs text-muted-foreground">
                        {ev}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              {tCommon("cancel")}
            </Button>
            <Button
              type="submit"
              disabled={
                submitting || !name || !url || selectedEvents.length === 0
              }
            >
              {submitting ? t("saving") : t("newWebhook")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

"use client";

import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { FormattedDate } from "@/components/FormattedDate";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { ServerPublic } from "@/lib/types";
import {
  saveAuthentikConfigAction,
  triggerAuthentikSyncAction,
} from "./actions";

interface AuthentikManagerProps {
  server: ServerPublic;
  onChanged: () => void;
}

export function AuthentikManager({ server, onChanged }: AuthentikManagerProps) {
  const [url, setUrl] = useState(server.authentikUrl ?? "");
  const [apiToken, setApiToken] = useState("");
  const [syncEnabled, setSyncEnabled] = useState(server.authentikSyncEnabled);
  const [isSaving, setIsSaving] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await saveAuthentikConfigAction(server.id, {
        authentikUrl: url.trim() || null,
        apiToken: apiToken.trim() || undefined,
        syncEnabled,
      });
      toast.success("Authentik configuration saved");
      setApiToken("");
      onChanged();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Failed to save authentik configuration",
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleSyncNow = async () => {
    setIsSyncing(true);
    try {
      const result = await triggerAuthentikSyncAction(server.id);
      if (result.success) {
        toast.success(result.message);
      } else {
        toast.error(result.message);
      }
    } catch {
      toast.error("Failed to trigger authentik sync");
    } finally {
      setIsSyncing(false);
    }
  };

  return (
    <Card className="w-full mb-6">
      <CardHeader>
        <CardTitle>Authentik Group Sync</CardTitle>
        <CardDescription>
          Connect an authentik instance to sync group memberships. Group rules
          below route users to different AI providers.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="authentik-url">Authentik URL</Label>
          <Input
            id="authentik-url"
            placeholder="https://auth.example.com"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="authentik-token">API Token</Label>
          <Input
            id="authentik-token"
            type="password"
            placeholder={
              server.hasAuthentikApiToken
                ? "Token saved (enter new token to replace)"
                : "Service account API token"
            }
            value={apiToken}
            onChange={(e) => setApiToken(e.target.value)}
          />
          {server.hasAuthentikApiToken && !apiToken && (
            <p className="text-xs text-green-600 dark:text-green-400">
              An API token is already saved. Leave empty to keep it.
            </p>
          )}
        </div>

        <div className="flex items-center justify-between">
          <div className="space-y-0.5">
            <Label htmlFor="authentik-sync-enabled">Enable group sync</Label>
            <p className="text-xs text-muted-foreground">
              Syncs group memberships every 15 minutes (adjustable in Settings
              &gt; Jobs)
            </p>
          </div>
          <Switch
            id="authentik-sync-enabled"
            checked={syncEnabled}
            onCheckedChange={setSyncEnabled}
          />
        </div>

        <div className="flex items-center justify-between">
          <p className="text-sm text-muted-foreground">
            Last synced:{" "}
            <FormattedDate
              date={server.authentikLastSyncedAt}
              format="datetime"
              relative
              fallback="never"
            />
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={handleSyncNow}
              disabled={isSyncing || !server.authentikSyncEnabled}
            >
              {isSyncing ? (
                <>
                  <RefreshCw className="h-4 w-4 mr-1 animate-spin" /> Syncing...
                </>
              ) : (
                <>
                  <RefreshCw className="h-4 w-4 mr-1" /> Sync Now
                </>
              )}
            </Button>
            <Button type="button" onClick={handleSave} disabled={isSaving}>
              {isSaving ? "Saving..." : "Save"}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

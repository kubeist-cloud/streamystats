"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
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
import { saveSeerrConfigAction, testSeerrConnectionAction } from "./actions";

interface SeerrSettingsManagerProps {
  server: ServerPublic;
}

export function SeerrSettingsManager({ server }: SeerrSettingsManagerProps) {
  const router = useRouter();
  const [seerrUrl, setSeerrUrl] = useState(server.seerrUrl ?? "");
  const [seerrInternalUrl, setSeerrInternalUrl] = useState(
    server.seerrInternalUrl ?? "",
  );
  const [apiKey, setApiKey] = useState("");
  const [enabled, setEnabled] = useState(server.seerrEnabled);
  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await saveSeerrConfigAction(server.id, {
        seerrUrl: seerrUrl.trim() || null,
        seerrInternalUrl: seerrInternalUrl.trim() || null,
        apiKey: apiKey.trim() || undefined,
        enabled,
      });
      toast.success("Seerr configuration saved");
      setApiKey("");
      router.refresh();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to save configuration",
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleTest = async () => {
    setIsTesting(true);
    try {
      const result = await testSeerrConnectionAction(server.id);
      if (result.success) {
        toast.success(result.message);
      } else {
        toast.error(result.message);
      }
    } catch {
      toast.error("Failed to test Seerr connection");
    } finally {
      setIsTesting(false);
    }
  };

  return (
    <Card className="w-full mb-6">
      <CardHeader>
        <CardTitle>Seerr</CardTitle>
        <CardDescription>
          Connect a Seerr (Jellyseerr/Overseerr-compatible) instance so the AI
          assistant and users can search and request media that isn't in the
          library yet.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between rounded-lg border p-4">
          <div className="space-y-0.5">
            <Label htmlFor="seerr-enabled" className="text-base">
              Enable Seerr integration
            </Label>
            <p className="text-sm text-muted-foreground">
              Expose Seerr search and request tools to the AI assistant.
            </p>
          </div>
          <Switch
            id="seerr-enabled"
            checked={enabled}
            onCheckedChange={setEnabled}
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="seerr-internal-url">Internal URL</Label>
          <Input
            id="seerr-internal-url"
            value={seerrInternalUrl}
            onChange={(e) => setSeerrInternalUrl(e.target.value)}
            placeholder="http://seerr:5055"
          />
          <p className="text-xs text-muted-foreground">
            Used server-side for API calls (container/LAN address).
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="seerr-url">Public URL (optional)</Label>
          <Input
            id="seerr-url"
            value={seerrUrl}
            onChange={(e) => setSeerrUrl(e.target.value)}
            placeholder="https://seerr.example.com"
          />
          <p className="text-xs text-muted-foreground">
            Used for user-facing links in the UI and chat responses.
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="seerr-api-key">API Key</Label>
          <Input
            id="seerr-api-key"
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={
              server.hasSeerrApiKey
                ? "API key configured (enter to replace)"
                : "Seerr API key"
            }
          />
          <p className="text-xs text-muted-foreground">
            {server.hasSeerrApiKey
              ? "An API key is stored. Leave blank to keep it."
              : "Found in Seerr under Settings → General → API Key."}
          </p>
        </div>

        <div className="flex items-center gap-2 pt-2">
          <Button onClick={handleSave} disabled={isSaving}>
            {isSaving ? "Saving..." : "Save"}
          </Button>
          <Button
            variant="outline"
            onClick={handleTest}
            disabled={isTesting || !server.hasSeerrApiKey}
          >
            {isTesting ? "Testing..." : "Test Connection"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

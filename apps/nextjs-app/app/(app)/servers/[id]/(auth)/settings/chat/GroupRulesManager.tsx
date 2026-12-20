"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type {
  AiProviderGroupRuleWithProvider,
  AiProviderPublic,
} from "@/lib/db/ai-providers";
import { previewUserProviderAction, saveGroupRulesAction } from "./actions";

interface RuleDraft {
  key: number;
  groupName: string;
  aiProviderId: number | null;
  enabled: boolean;
}

interface GroupRulesManagerProps {
  serverId: number;
  initialRules: AiProviderGroupRuleWithProvider[];
  providers: AiProviderPublic[];
  knownGroups: string[];
  users: Array<{ id: string; name: string }>;
  onChanged: () => void;
}

let nextKey = 1;

export function GroupRulesManager({
  serverId,
  initialRules,
  providers,
  knownGroups,
  users,
  onChanged,
}: GroupRulesManagerProps) {
  const [rules, setRules] = useState<RuleDraft[]>([]);
  const [previewUserId, setPreviewUserId] = useState<string>("");
  const [previewResult, setPreviewResult] = useState<{
    name: string;
    model: string;
    source: string;
    matchedGroup: string | null;
  } | null>(null);
  const [previewLoaded, setPreviewLoaded] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setRules(
      initialRules.map((r) => ({
        key: nextKey++,
        groupName: r.groupName,
        aiProviderId: r.aiProviderId,
        enabled: r.enabled,
      })),
    );
  }, [initialRules]);

  useEffect(() => {
    if (!previewUserId) {
      setPreviewResult(null);
      setPreviewLoaded(false);
      return;
    }
    let cancelled = false;
    previewUserProviderAction(serverId, previewUserId).then((result) => {
      if (cancelled) return;
      setPreviewResult(result);
      setPreviewLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [serverId, previewUserId]);

  const moveRule = (index: number, direction: -1 | 1) => {
    setRules((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const updateRule = (key: number, patch: Partial<RuleDraft>) => {
    setRules((current) =>
      current.map((r) => (r.key === key ? { ...r, ...patch } : r)),
    );
  };

  const removeRule = (key: number) => {
    setRules((current) => current.filter((r) => r.key !== key));
  };

  const addRule = () => {
    setRules((current) => [
      ...current,
      {
        key: nextKey++,
        groupName: "",
        aiProviderId: providers[0]?.id ?? null,
        enabled: true,
      },
    ]);
  };

  const handleSave = async () => {
    const invalid = rules.some((r) => !r.groupName.trim() || !r.aiProviderId);
    if (invalid) {
      toast.error("Every rule needs a group name and a provider");
      return;
    }

    setIsSaving(true);
    try {
      await saveGroupRulesAction(
        serverId,
        rules.map((r, index) => ({
          groupName: r.groupName.trim(),
          aiProviderId: r.aiProviderId ?? 0,
          // Persist list order as priority so the first row wins
          priority: (index + 1) * 10,
          enabled: r.enabled,
        })),
      );
      toast.success("Group rules saved");
      onChanged();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to save rules",
      );
    } finally {
      setIsSaving(false);
    }
  };

  const enabledProviders = providers.filter((p) => p.enabled);

  return (
    <Card className="w-full mb-6">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <div>
          <CardTitle>Group Routing Rules</CardTitle>
          <CardDescription>
            Route authentik groups to AI providers. The first matching rule (top
            to bottom) wins; unmatched users get the default provider.
          </CardDescription>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={addRule}
          disabled={providers.length === 0}
        >
          <Plus className="h-4 w-4 mr-1" /> Add Rule
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {rules.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No rules configured. All users get the default provider.
          </p>
        ) : (
          <div className="space-y-2">
            {rules.map((rule, index) => (
              <div
                key={rule.key}
                className="flex items-center gap-2 rounded-md border p-2"
              >
                <div className="flex flex-col">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6"
                    disabled={index === 0}
                    onClick={() => moveRule(index, -1)}
                    aria-label="Move rule up"
                  >
                    <ArrowUp className="h-3 w-3" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6"
                    disabled={index === rules.length - 1}
                    onClick={() => moveRule(index, 1)}
                    aria-label="Move rule down"
                  >
                    <ArrowDown className="h-3 w-3" />
                  </Button>
                </div>

                <div className="flex-1 space-y-1">
                  <Label className="text-xs">Authentik group</Label>
                  <Input
                    list={`known-groups-${serverId}`}
                    placeholder="e.g. admins, power-users"
                    value={rule.groupName}
                    onChange={(e) =>
                      updateRule(rule.key, { groupName: e.target.value })
                    }
                  />
                </div>

                <div className="w-48 space-y-1">
                  <Label className="text-xs">Provider</Label>
                  <Select
                    value={rule.aiProviderId?.toString() ?? ""}
                    onValueChange={(value) =>
                      updateRule(rule.key, {
                        aiProviderId: Number.parseInt(value, 10),
                      })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select provider" />
                    </SelectTrigger>
                    <SelectContent>
                      {providers.map((p) => (
                        <SelectItem key={p.id} value={p.id.toString()}>
                          {p.name}
                          {p.isDefault ? " (default)" : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <Label className="text-xs">Enabled</Label>
                  <div className="flex h-9 items-center">
                    <Switch
                      checked={rule.enabled}
                      onCheckedChange={(checked) =>
                        updateRule(rule.key, { enabled: checked })
                      }
                    />
                  </div>
                </div>

                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => removeRule(rule.key)}
                  aria-label="Remove rule"
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
          </div>
        )}

        <datalist id={`known-groups-${serverId}`}>
          {knownGroups.map((group) => (
            <option key={group} value={group} />
          ))}
        </datalist>

        {enabledProviders.length === 0 && providers.length > 0 && (
          <p className="text-xs text-amber-600 dark:text-amber-400">
            All providers are disabled — rules will not match until one is
            enabled.
          </p>
        )}

        <div className="flex justify-end">
          <Button
            type="button"
            onClick={handleSave}
            disabled={isSaving || providers.length === 0}
          >
            {isSaving ? "Saving..." : "Save Rules"}
          </Button>
        </div>

        <div className="border-t pt-4 space-y-2">
          <Label htmlFor="preview-user">Preview user routing</Label>
          <div className="flex items-center gap-2">
            <Select value={previewUserId} onValueChange={setPreviewUserId}>
              <SelectTrigger id="preview-user" className="w-64">
                <SelectValue placeholder="Select a user" />
              </SelectTrigger>
              <SelectContent>
                {users.map((user) => (
                  <SelectItem key={user.id} value={user.id}>
                    {user.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {previewLoaded &&
              (previewResult ? (
                <p className="text-sm text-muted-foreground">
                  resolves to{" "}
                  <span className="font-medium text-foreground">
                    {previewResult.name}
                  </span>{" "}
                  ({previewResult.model}
                  {previewResult.matchedGroup
                    ? `, via group "${previewResult.matchedGroup}"`
                    : `, ${previewResult.source}`}
                  )
                </p>
              ) : (
                <p className="text-sm text-muted-foreground">
                  no provider resolves — chat unavailable for this user
                </p>
              ))}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

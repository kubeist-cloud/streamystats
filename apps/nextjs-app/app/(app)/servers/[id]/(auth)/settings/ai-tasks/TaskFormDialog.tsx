"use client";

import { Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { Textarea } from "@/components/ui/textarea";
import { isValidCronExpression } from "@/lib/cron";
import type { AiProviderPublic } from "@/lib/db/ai-providers";
import type {
  AiTaskInput,
  AiTaskTargetType,
  AiTaskWithStats,
} from "@/lib/db/ai-tasks";

const TOOL_GROUP_OPTIONS = [
  { value: "library", label: "Library" },
  { value: "recommendations", label: "Recommendations" },
  { value: "watchlists", label: "Watchlists" },
  { value: "seerr_search", label: "Seerr search" },
  { value: "seerr_request", label: "Seerr requests" },
] as const;

export const WEEKLY_WATCHLIST_PRESET: AiTaskInput = {
  name: "Weekly Personalized Watchlist",
  description:
    "Every Monday, curate a fresh 'Weekly Picks' watchlist for each user.",
  cronExpression: "0 6 * * 1",
  targetType: "all_users",
  optInByDefault: true,
  allowedToolGroups: ["library", "recommendations", "watchlists"],
  maxSteps: 10,
  maxSeerrRequests: 3,
  prompt: `Create a personalized weekly watchlist for {{userName}} (today: {{date}}, week {{weekNumber}}).

Steps:
1. Look at their recent watch history and top genres to understand their taste.
2. Get personalized recommendations they have NOT watched yet.
3. Check if they already have a watchlist named "Weekly Picks".
4. Create it if missing, otherwise replaceWatchlistItems so it contains exactly 10 fresh unwatched recommendations, ordered best-first.
5. Reply with a short markdown summary listing the 10 picks (with item:// links) and one line each on why it fits their taste.`,
};

interface TaskFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  task: AiTaskWithStats | null;
  providers: AiProviderPublic[];
  users: Array<{ id: string; name: string }>;
  onSave: (input: AiTaskInput, taskId?: number) => Promise<void>;
}

export function TaskFormDialog({
  open,
  onOpenChange,
  task,
  providers,
  users,
  onSave,
}: TaskFormDialogProps) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [prompt, setPrompt] = useState("");
  const [cronExpression, setCronExpression] = useState("0 6 * * 1");
  const [timezone, setTimezone] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [targetType, setTargetType] = useState<AiTaskTargetType>("all_users");
  const [targetGroupName, setTargetGroupName] = useState("");
  const [targetUserIds, setTargetUserIds] = useState<string[]>([]);
  const [optInByDefault, setOptInByDefault] = useState(true);
  const [allowedToolGroups, setAllowedToolGroups] = useState<string[]>([
    "library",
    "recommendations",
    "watchlists",
  ]);
  const [aiProviderOverrideId, setAiProviderOverrideId] = useState<
    number | null
  >(null);
  const [maxSteps, setMaxSteps] = useState(8);
  const [maxSeerrRequests, setMaxSeerrRequests] = useState(3);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (task) {
      setName(task.name);
      setDescription(task.description ?? "");
      setPrompt(task.prompt);
      setCronExpression(task.cronExpression);
      setTimezone(task.timezone ?? "");
      setEnabled(task.enabled);
      setTargetType(task.targetType as AiTaskTargetType);
      setTargetGroupName(task.targetGroupName ?? "");
      setTargetUserIds(task.targetUserIds ?? []);
      setOptInByDefault(task.optInByDefault);
      setAllowedToolGroups(task.allowedToolGroups ?? []);
      setAiProviderOverrideId(task.aiProviderOverrideId);
      setMaxSteps(task.maxSteps);
      setMaxSeerrRequests(task.maxSeerrRequests);
    } else {
      setName("");
      setDescription("");
      setPrompt("");
      setCronExpression("0 6 * * 1");
      setTimezone("");
      setEnabled(true);
      setTargetType("all_users");
      setTargetGroupName("");
      setTargetUserIds([]);
      setOptInByDefault(true);
      setAllowedToolGroups(["library", "recommendations", "watchlists"]);
      setAiProviderOverrideId(null);
      setMaxSteps(8);
      setMaxSeerrRequests(3);
    }
  }, [open, task]);

  const applyPreset = () => {
    setName(WEEKLY_WATCHLIST_PRESET.name);
    setDescription(WEEKLY_WATCHLIST_PRESET.description ?? "");
    setPrompt(WEEKLY_WATCHLIST_PRESET.prompt);
    setCronExpression(WEEKLY_WATCHLIST_PRESET.cronExpression);
    setTargetType(WEEKLY_WATCHLIST_PRESET.targetType ?? "all_users");
    setOptInByDefault(WEEKLY_WATCHLIST_PRESET.optInByDefault ?? true);
    setAllowedToolGroups(WEEKLY_WATCHLIST_PRESET.allowedToolGroups ?? []);
    setMaxSteps(WEEKLY_WATCHLIST_PRESET.maxSteps ?? 8);
    setMaxSeerrRequests(WEEKLY_WATCHLIST_PRESET.maxSeerrRequests ?? 3);
  };

  const toggleToolGroup = (group: string, checked: boolean) => {
    setAllowedToolGroups((current) =>
      checked ? [...current, group] : current.filter((g) => g !== group),
    );
  };

  const toggleTargetUser = (userId: string, checked: boolean) => {
    setTargetUserIds((current) =>
      checked ? [...current, userId] : current.filter((id) => id !== userId),
    );
  };

  const handleSubmit = async () => {
    if (!name.trim()) {
      toast.error("Name is required");
      return;
    }
    if (!prompt.trim()) {
      toast.error("Prompt is required");
      return;
    }
    if (!isValidCronExpression(cronExpression)) {
      toast.error("Cron expression must be a valid 5-field cron");
      return;
    }
    if (targetType === "authentik_group" && !targetGroupName.trim()) {
      toast.error("Group name is required for group targeting");
      return;
    }
    if (targetType === "specific_users" && targetUserIds.length === 0) {
      toast.error("Pick at least one user");
      return;
    }

    setIsSaving(true);
    try {
      await onSave(
        {
          name: name.trim(),
          description: description.trim() || null,
          prompt: prompt.trim(),
          cronExpression: cronExpression.trim(),
          timezone: timezone.trim() || null,
          enabled,
          targetType,
          targetGroupName:
            targetType === "authentik_group" ? targetGroupName.trim() : null,
          targetUserIds: targetType === "specific_users" ? targetUserIds : [],
          optInByDefault,
          allowedToolGroups,
          aiProviderOverrideId,
          maxSteps,
          maxSeerrRequests,
        },
        task?.id,
      );
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to save task",
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{task ? "Edit task" : "New AI task"}</DialogTitle>
          <DialogDescription>
            A recurring prompt the AI runs for each targeted user. Placeholders
            available in the prompt: {"{{userName}}"}, {"{{date}}"},{" "}
            {"{{weekNumber}}"}.
          </DialogDescription>
        </DialogHeader>

        {!task && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
            onClick={applyPreset}
          >
            <Sparkles className="h-4 w-4 mr-1" />
            Weekly Personalized Watchlist preset
          </Button>
        )}

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="task-name">Name</Label>
            <Input
              id="task-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Weekly Personalized Watchlist"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="task-description">Description (optional)</Label>
            <Input
              id="task-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="task-prompt">Prompt</Label>
            <Textarea
              id="task-prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              rows={8}
              placeholder="What should the AI do for each user?"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="task-cron">Cron expression</Label>
              <Input
                id="task-cron"
                value={cronExpression}
                onChange={(e) => setCronExpression(e.target.value)}
                placeholder="0 6 * * 1"
                className="font-mono"
              />
              <p className="text-xs text-muted-foreground">
                5 fields: minute hour day-of-month month day-of-week
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="task-timezone">Timezone (optional)</Label>
              <Input
                id="task-timezone"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                placeholder="Server timezone"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Target</Label>
              <Select
                value={targetType}
                onValueChange={(v) => setTargetType(v as AiTaskTargetType)}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all_users">All users</SelectItem>
                  <SelectItem value="authentik_group">
                    Authentik group
                  </SelectItem>
                  <SelectItem value="specific_users">Specific users</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Provider override (optional)</Label>
              <Select
                value={
                  aiProviderOverrideId != null
                    ? String(aiProviderOverrideId)
                    : "auto"
                }
                onValueChange={(v) =>
                  setAiProviderOverrideId(v === "auto" ? null : Number(v))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">
                    Resolve per user (group rules)
                  </SelectItem>
                  {providers.map((p) => (
                    <SelectItem key={p.id} value={String(p.id)}>
                      {p.name} ({p.model})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {targetType === "authentik_group" && (
            <div className="space-y-1.5">
              <Label htmlFor="task-group">Authentik group name</Label>
              <Input
                id="task-group"
                value={targetGroupName}
                onChange={(e) => setTargetGroupName(e.target.value)}
                placeholder="e.g. media-buffs"
              />
            </div>
          )}

          {targetType === "specific_users" && (
            <div className="space-y-1.5">
              <p className="text-sm font-medium leading-none">Users</p>
              <div className="border border-border rounded-md p-2 max-h-40 overflow-y-auto space-y-1">
                {users.map((u) => (
                  <div key={u.id} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      id={`task-user-${u.id}`}
                      checked={targetUserIds.includes(u.id)}
                      onCheckedChange={(checked) =>
                        toggleTargetUser(u.id, checked === true)
                      }
                    />
                    <Label
                      htmlFor={`task-user-${u.id}`}
                      className="cursor-pointer font-normal"
                    >
                      {u.name}
                    </Label>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <p className="text-sm font-medium leading-none">
              Allowed tool groups
            </p>
            <div className="flex flex-wrap gap-4 border border-border rounded-md p-3">
              {TOOL_GROUP_OPTIONS.map((opt) => (
                <div
                  key={opt.value}
                  className="flex items-center gap-2 text-sm"
                >
                  <Checkbox
                    id={`tool-group-${opt.value}`}
                    checked={allowedToolGroups.includes(opt.value)}
                    onCheckedChange={(checked) =>
                      toggleToolGroup(opt.value, checked === true)
                    }
                  />
                  <Label
                    htmlFor={`tool-group-${opt.value}`}
                    className="cursor-pointer font-normal"
                  >
                    {opt.label}
                  </Label>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="task-max-steps">Max agent steps</Label>
              <Input
                id="task-max-steps"
                type="number"
                min={1}
                max={30}
                value={maxSteps}
                onChange={(e) => setMaxSteps(Number(e.target.value) || 8)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="task-max-seerr">Max Seerr requests</Label>
              <Input
                id="task-max-seerr"
                type="number"
                min={0}
                max={20}
                value={maxSeerrRequests}
                onChange={(e) =>
                  setMaxSeerrRequests(Number(e.target.value) || 0)
                }
              />
            </div>
          </div>

          <div className="flex items-center gap-6">
            <div className="flex items-center gap-2">
              <Switch
                id="task-enabled"
                checked={enabled}
                onCheckedChange={setEnabled}
              />
              <Label htmlFor="task-enabled">Enabled</Label>
            </div>
            <div className="flex items-center gap-2">
              <Switch
                id="task-optin"
                checked={optInByDefault}
                onCheckedChange={setOptInByDefault}
              />
              <Label htmlFor="task-optin">Users opted in by default</Label>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isSaving}
          >
            Cancel
          </Button>
          <Button onClick={handleSubmit} disabled={isSaving}>
            {isSaving ? "Saving…" : task ? "Save changes" : "Create task"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

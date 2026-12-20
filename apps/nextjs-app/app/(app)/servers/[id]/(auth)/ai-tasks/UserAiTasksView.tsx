"use client";

import type { AiTaskRun } from "@streamystats/database";
import { ExternalLink, Play } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Streamdown } from "streamdown";
import { SeerrLink, WatchlistLink } from "@/components/ChatDialog";
import { FormattedDate } from "@/components/FormattedDate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { chatRehypePlugins } from "@/lib/ai/chat-markdown";
import type { VisibleAiTask } from "@/lib/db/ai-tasks";

interface TaskRunWithName extends AiTaskRun {
  taskName: string;
}

interface UserAiTasksViewProps {
  serverId: number;
  seerrUrl: string | null;
  tasks: VisibleAiTask[];
  initialRuns: TaskRunWithName[];
}

export function UserAiTasksView({
  serverId,
  seerrUrl,
  tasks,
  initialRuns,
}: UserAiTasksViewProps) {
  const router = useRouter();
  const [busyTaskId, setBusyTaskId] = useState<number | null>(null);

  const savePreference = async (
    taskId: number,
    optedIn: boolean,
    customPromptNote: string | null,
  ) => {
    setBusyTaskId(taskId);
    try {
      const res = await fetch(
        `/api/servers/${serverId}/ai-tasks/${taskId}/preference`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ optedIn, customPromptNote }),
        },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error ?? "Failed to save preference");
      }
      toast.success("Preference saved");
      router.refresh();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to save preference",
      );
    } finally {
      setBusyTaskId(null);
    }
  };

  const runNow = async (taskId: number) => {
    setBusyTaskId(taskId);
    try {
      const res = await fetch(
        `/api/servers/${serverId}/ai-tasks/${taskId}/trigger`,
        { method: "POST" },
      );
      if (res.status === 429) {
        toast.error("You can only run this task once per hour");
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(body?.error ?? "Failed to trigger task");
      }
      toast.success("Task queued — check back in a minute");
      setTimeout(() => router.refresh(), 3000);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to trigger task",
      );
    } finally {
      setBusyTaskId(null);
    }
  };

  return (
    <div className="space-y-8">
      <div className="space-y-4">
        {tasks.length === 0 ? (
          <Card>
            <CardContent className="py-8 text-center text-sm text-muted-foreground">
              No AI automations are available for your account yet.
            </CardContent>
          </Card>
        ) : (
          tasks.map(({ task, optedIn, customPromptNote, latestRun }) => (
            <TaskCard
              key={task.id}
              task={task}
              optedIn={optedIn}
              customPromptNote={customPromptNote}
              latestRun={latestRun}
              busy={busyTaskId === task.id}
              onSavePreference={savePreference}
              onRunNow={runNow}
            />
          ))
        )}
      </div>

      <div>
        <h2 className="text-xl font-semibold mb-4">Recent results</h2>
        {initialRuns.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing has been generated for you yet.
          </p>
        ) : (
          <div className="space-y-4">
            {initialRuns.map((run) => (
              <RunSummaryCard
                key={run.id}
                run={run}
                serverId={serverId}
                seerrUrl={seerrUrl}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function TaskCard({
  task,
  optedIn,
  customPromptNote,
  latestRun,
  busy,
  onSavePreference,
  onRunNow,
}: {
  task: VisibleAiTask["task"];
  optedIn: boolean;
  customPromptNote: string | null;
  latestRun: AiTaskRun | null;
  busy: boolean;
  onSavePreference: (
    taskId: number,
    optedIn: boolean,
    note: string | null,
  ) => Promise<void>;
  onRunNow: (taskId: number) => Promise<void>;
}) {
  const [note, setNote] = useState(customPromptNote ?? "");

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div>
            <CardTitle className="text-lg">{task.name}</CardTitle>
            {task.description && (
              <CardDescription className="mt-1">
                {task.description}
              </CardDescription>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-sm text-muted-foreground">Opt in</span>
            <Switch
              checked={optedIn}
              disabled={busy}
              onCheckedChange={(checked) =>
                onSavePreference(task.id, checked, note.trim() || null)
              }
            />
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center gap-4 text-xs text-muted-foreground">
          <span>
            Schedule:{" "}
            <code className="bg-muted px-1 py-0.5 rounded">
              {task.cronExpression}
            </code>
          </span>
          {latestRun && (
            <span>
              Last result: <FormattedDate date={latestRun.createdAt} relative />{" "}
              ({latestRun.status})
            </span>
          )}
        </div>

        {optedIn && (
          <div className="space-y-2">
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional note for the AI — e.g. 'I prefer thrillers, no horror'"
              rows={2}
              maxLength={1000}
            />
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  onSavePreference(task.id, true, note.trim() || null)
                }
              >
                Save note
              </Button>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => onRunNow(task.id)}
              >
                <Play className="h-3.5 w-3.5 mr-1" />
                Run for me now
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function RunSummaryCard({
  run,
  serverId,
  seerrUrl,
}: {
  run: TaskRunWithName;
  serverId: number;
  seerrUrl: string | null;
}) {
  const components = useMemo(
    () => ({
      a: ({
        href,
        children,
      }: {
        href?: string;
        children?: React.ReactNode;
      }) => {
        if (href?.startsWith("item://")) {
          const itemId = href.replace("item://", "");
          return (
            <Link
              href={`/servers/${serverId}/library/${itemId}`}
              className="text-primary hover:underline font-medium"
            >
              {children}
            </Link>
          );
        }
        if (href?.startsWith("watchlist://")) {
          const watchlistId = href.replace("watchlist://", "");
          return (
            <WatchlistLink
              watchlistId={watchlistId}
              serverId={String(serverId)}
            >
              {children}
            </WatchlistLink>
          );
        }
        if (href?.startsWith("seerr://")) {
          const [mediaType, tmdbId] = href.replace("seerr://", "").split("/");
          if (
            (mediaType === "movie" || mediaType === "tv") &&
            tmdbId &&
            /^\d+$/.test(tmdbId)
          ) {
            return (
              <SeerrLink
                mediaType={mediaType}
                tmdbId={tmdbId}
                seerrUrl={seerrUrl}
              >
                {children}
              </SeerrLink>
            );
          }
        }
        return (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline inline-flex items-center gap-0.5"
          >
            {children}
            <ExternalLink className="h-3 w-3" />
          </a>
        );
      },
    }),
    [serverId, seerrUrl],
  );

  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base">{run.taskName}</CardTitle>
          <div className="flex items-center gap-2">
            <Badge
              variant={run.status === "completed" ? "secondary" : "outline"}
            >
              {run.status}
            </Badge>
            <FormattedDate
              date={run.createdAt}
              relative
              className="text-xs text-muted-foreground"
            />
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {run.errorMessage && (
          <p className="text-sm text-red-500">{run.errorMessage}</p>
        )}
        {run.summaryText ? (
          <Streamdown
            components={components}
            rehypePlugins={chatRehypePlugins}
            className="text-sm [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
          >
            {run.summaryText}
          </Streamdown>
        ) : (
          !run.errorMessage && (
            <p className="text-sm text-muted-foreground">
              {run.status === "running" || run.status === "pending"
                ? "Running…"
                : "No summary produced."}
            </p>
          )
        )}
      </CardContent>
    </Card>
  );
}

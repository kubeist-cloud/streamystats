"use client";

import type { AiTaskRun } from "@streamystats/database";
import { History, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Streamdown } from "streamdown";
import { createSummaryLinkComponents } from "@/components/ai-summary-links";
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
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { chatRehypePlugins } from "@/lib/ai/chat-markdown";
import type { AiProviderPublic } from "@/lib/db/ai-providers";
import type { AiTaskInput, AiTaskWithStats } from "@/lib/db/ai-tasks";
import {
  createAiTaskAction,
  deleteAiTaskAction,
  getTaskRunsAction,
  triggerAiTaskAction,
  updateAiTaskAction,
} from "./actions";
import { TaskFormDialog } from "./TaskFormDialog";

interface AiTasksManagerProps {
  serverId: number;
  tasks: AiTaskWithStats[];
  providers: AiProviderPublic[];
  users: Array<{ id: string; name: string }>;
  seerrUrl: string | null;
}

function targetBadge(task: AiTaskWithStats): string {
  if (task.targetType === "authentik_group") {
    return `Group: ${task.targetGroupName ?? "?"}`;
  }
  if (task.targetType === "specific_users") {
    return `${task.targetUserIds?.length ?? 0} users`;
  }
  return "All users";
}

const RUN_STATUS_COLORS: Record<string, string> = {
  completed: "text-green-500",
  failed: "text-red-500",
  skipped: "text-yellow-500",
  running: "text-blue-500",
  pending: "text-muted-foreground",
};

export function AiTasksManager({
  serverId,
  tasks,
  providers,
  users,
  seerrUrl,
}: AiTasksManagerProps) {
  const router = useRouter();
  const [formOpen, setFormOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<AiTaskWithStats | null>(null);
  const [historyTask, setHistoryTask] = useState<AiTaskWithStats | null>(null);
  const [historyRuns, setHistoryRuns] = useState<AiTaskRun[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [busyTaskId, setBusyTaskId] = useState<number | null>(null);

  const refresh = () => router.refresh();

  const openHistory = async (task: AiTaskWithStats) => {
    setHistoryTask(task);
    setHistoryLoading(true);
    try {
      const runs = await getTaskRunsAction(serverId, task.id, 50);
      setHistoryRuns(runs);
    } catch {
      toast.error("Failed to load run history");
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleToggleEnabled = async (task: AiTaskWithStats) => {
    setBusyTaskId(task.id);
    try {
      await updateAiTaskAction(serverId, task.id, { enabled: !task.enabled });
      refresh();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to update task",
      );
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleRunNow = async (task: AiTaskWithStats) => {
    setBusyTaskId(task.id);
    try {
      const { queuedCount } = await triggerAiTaskAction(serverId, task.id);
      toast.success(
        queuedCount > 0
          ? `Queued ${queuedCount} run${queuedCount === 1 ? "" : "s"}`
          : "No eligible users opted in — nothing queued",
      );
      refresh();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to trigger task",
      );
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleDelete = async (task: AiTaskWithStats) => {
    setBusyTaskId(task.id);
    try {
      await deleteAiTaskAction(serverId, task.id);
      toast.success(`Deleted "${task.name}"`);
      refresh();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to delete task",
      );
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleSave = async (input: AiTaskInput, taskId?: number) => {
    if (taskId) {
      await updateAiTaskAction(serverId, taskId, input);
      toast.success("Task updated");
    } else {
      await createAiTaskAction(serverId, input);
      toast.success("Task created");
    }
    setFormOpen(false);
    setEditingTask(null);
    refresh();
  };

  return (
    <Card className="w-full mb-6">
      <CardHeader>
        <div className="flex items-center justify-between">
          <div>
            <CardTitle>Scheduled AI Tasks</CardTitle>
            <CardDescription>
              Recurring prompts the AI runs for targeted users — e.g. a weekly
              curated watchlist. Schedules run in each task's timezone (or the
              server's).
            </CardDescription>
          </div>
          <Button
            onClick={() => {
              setEditingTask(null);
              setFormOpen(true);
            }}
          >
            <Plus className="h-4 w-4 mr-1" />
            New Task
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {tasks.length === 0 ? (
          <div className="text-sm text-muted-foreground py-6 text-center">
            No scheduled AI tasks yet.{" "}
            <button
              type="button"
              className="text-primary hover:underline"
              onClick={() => {
                setEditingTask(null);
                setFormOpen(true);
              }}
            >
              Create your first task
            </button>{" "}
            — the "Weekly Personalized Watchlist" preset is a good start.
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Schedule</TableHead>
                <TableHead>Target</TableHead>
                <TableHead>Tools</TableHead>
                <TableHead>Last run</TableHead>
                <TableHead className="w-[60px]">Enabled</TableHead>
                <TableHead className="w-[160px]" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {tasks.map((task) => (
                <TableRow key={task.id}>
                  <TableCell>
                    <div className="font-medium">{task.name}</div>
                    {task.description && (
                      <div className="text-xs text-muted-foreground line-clamp-1">
                        {task.description}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>
                    <code className="text-xs bg-muted px-1.5 py-0.5 rounded">
                      {task.cronExpression}
                    </code>
                    <div className="text-xs text-muted-foreground">
                      {task.timezone ?? "server tz"}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary">{targetBadge(task)}</Badge>
                    {task.optInByDefault === false && (
                      <Badge variant="outline" className="ml-1">
                        opt-in
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {(task.allowedToolGroups ?? []).map((g) => (
                        <Badge key={g} variant="outline" className="text-xs">
                          {g}
                        </Badge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell>
                    {task.latestRun ? (
                      <div>
                        <span
                          className={
                            RUN_STATUS_COLORS[task.latestRun.status] ??
                            "text-muted-foreground"
                          }
                        >
                          {task.latestRun.status}
                        </span>{" "}
                        <FormattedDate
                          date={task.latestRun.createdAt}
                          relative
                          className="text-xs text-muted-foreground"
                        />
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        never
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    <Switch
                      checked={task.enabled}
                      disabled={busyTaskId === task.id}
                      onCheckedChange={() => handleToggleEnabled(task)}
                    />
                  </TableCell>
                  <TableCell>
                    <div className="flex gap-1 justify-end">
                      <Button
                        variant="ghost"
                        size="icon"
                        title="Run now"
                        disabled={busyTaskId === task.id}
                        onClick={() => handleRunNow(task)}
                      >
                        <Play className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        title="Run history"
                        onClick={() => openHistory(task)}
                      >
                        <History className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        title="Edit"
                        onClick={() => {
                          setEditingTask(task);
                          setFormOpen(true);
                        }}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        title="Delete"
                        disabled={busyTaskId === task.id}
                        onClick={() => handleDelete(task)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <TaskFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        task={editingTask}
        providers={providers}
        users={users}
        onSave={handleSave}
      />

      <Sheet
        open={historyTask !== null}
        onOpenChange={(open) => !open && setHistoryTask(null)}
      >
        <SheetContent className="w-full sm:max-w-2xl overflow-y-auto">
          <SheetHeader>
            <SheetTitle>Run history — {historyTask?.name}</SheetTitle>
            <SheetDescription>
              Per-user executions, newest first.
            </SheetDescription>
          </SheetHeader>
          <div className="mt-4 space-y-3 px-4 pb-6">
            {historyLoading ? (
              <p className="text-sm text-muted-foreground">Loading…</p>
            ) : historyRuns.length === 0 ? (
              <p className="text-sm text-muted-foreground">No runs yet.</p>
            ) : (
              historyRuns.map((run) => (
                <RunCard
                  key={run.id}
                  run={run}
                  serverId={serverId}
                  seerrUrl={seerrUrl}
                />
              ))
            )}
          </div>
        </SheetContent>
      </Sheet>
    </Card>
  );
}

function RunCard({
  run,
  serverId,
  seerrUrl,
}: {
  run: AiTaskRun;
  serverId: number;
  seerrUrl: string | null;
}) {
  const components = useMemo(
    () => createSummaryLinkComponents({ serverId, seerrUrl }),
    [serverId, seerrUrl],
  );
  const [expanded, setExpanded] = useState(false);
  const userLabel = run.userId.slice(0, 8);

  return (
    <div className="border border-border rounded-lg p-3">
      <button
        type="button"
        className="w-full text-left"
        onClick={() => setExpanded((v) => !v)}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`text-xs font-medium ${RUN_STATUS_COLORS[run.status] ?? ""}`}
            >
              {run.status}
            </span>
            <span className="text-xs text-muted-foreground font-mono">
              user {userLabel}…
            </span>
            <Badge variant="outline" className="text-xs">
              {run.trigger}
            </Badge>
          </div>
          <FormattedDate
            date={run.createdAt}
            relative
            className="text-xs text-muted-foreground shrink-0"
          />
        </div>
        {(run.promptTokens || run.completionTokens) && (
          <div className="text-xs text-muted-foreground mt-1">
            {run.promptTokens ?? 0} in / {run.completionTokens ?? 0} out tokens
          </div>
        )}
      </button>
      {expanded && (
        <div className="mt-3 border-t border-border pt-3">
          {run.errorMessage && (
            <p className="text-xs text-red-500 mb-2">{run.errorMessage}</p>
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
            <p className="text-xs text-muted-foreground">No summary.</p>
          )}
          {run.toolCallsLog && run.toolCallsLog.length > 0 && (
            <div className="mt-2">
              <p className="text-xs font-medium mb-1">Tool calls</p>
              <ul className="text-xs text-muted-foreground space-y-0.5">
                {run.toolCallsLog.map((call, i) => (
                  <li key={i} className="font-mono">
                    {call.ok ? "✓" : "✗"} {call.tool}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

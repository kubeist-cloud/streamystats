"use client";

import { Loader, Pencil, Plus, Trash2, Zap } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { AiProviderPublic } from "@/lib/db/ai-providers";
import {
  deleteAiProviderAction,
  testAiProviderAction,
  updateAiProviderAction,
} from "./actions";
import { ProviderFormDialog } from "./ProviderFormDialog";

interface AiProvidersManagerProps {
  serverId: number;
  providers: AiProviderPublic[];
  onChanged: () => void;
}

export function AiProvidersManager({
  serverId,
  providers,
  onChanged,
}: AiProvidersManagerProps) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<AiProviderPublic | null>(null);
  const [deleting, setDeleting] = useState<AiProviderPublic | null>(null);
  const [testingId, setTestingId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const handleToggleEnabled = async (provider: AiProviderPublic) => {
    setBusyId(provider.id);
    try {
      await updateAiProviderAction(serverId, provider.id, {
        enabled: !provider.enabled,
      });
      onChanged();
    } catch {
      toast.error("Failed to update provider");
    } finally {
      setBusyId(null);
    }
  };

  const handleSetDefault = async (provider: AiProviderPublic) => {
    setBusyId(provider.id);
    try {
      await updateAiProviderAction(serverId, provider.id, {
        isDefault: !provider.isDefault,
      });
      toast.success(
        provider.isDefault
          ? `"${provider.name}" is no longer the default`
          : `"${provider.name}" is now the default provider`,
      );
      onChanged();
    } catch {
      toast.error("Failed to update provider");
    } finally {
      setBusyId(null);
    }
  };

  const handleTest = async (provider: AiProviderPublic) => {
    setTestingId(provider.id);
    try {
      const result = await testAiProviderAction(serverId, provider.id);
      if (result.success) {
        toast.success(`${provider.name}: ${result.message}`);
      } else {
        toast.error(`${provider.name}: ${result.message}`);
      }
    } catch {
      toast.error("Failed to test provider");
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleting) return;
    try {
      await deleteAiProviderAction(serverId, deleting.id);
      toast.success(`Provider "${deleting.name}" deleted`);
      setDeleting(null);
      onChanged();
    } catch {
      toast.error("Failed to delete provider");
    }
  };

  return (
    <Card className="w-full mb-6">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <div>
          <CardTitle>AI Providers</CardTitle>
          <CardDescription>
            Named AI providers. Users are routed to one through authentik group
            rules below, or the default fallback.
          </CardDescription>
        </div>
        <Button
          type="button"
          onClick={() => {
            setEditing(null);
            setDialogOpen(true);
          }}
        >
          <Plus className="h-4 w-4 mr-1" /> Add Provider
        </Button>
      </CardHeader>
      <CardContent>
        {providers.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No providers configured yet. Add one, or rely on the legacy chat
            configuration below while it is set.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Provider</TableHead>
                <TableHead>Model</TableHead>
                <TableHead>Enabled</TableHead>
                <TableHead>Default</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {providers.map((provider) => (
                <TableRow key={provider.id}>
                  <TableCell className="font-medium">
                    {provider.name}
                    {provider.hasApiKey ? null : (
                      <Badge variant="outline" className="ml-2">
                        no key
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell>{provider.provider}</TableCell>
                  <TableCell className="font-mono text-xs">
                    {provider.model}
                  </TableCell>
                  <TableCell>
                    <Switch
                      checked={provider.enabled}
                      disabled={busyId === provider.id}
                      onCheckedChange={() => handleToggleEnabled(provider)}
                      aria-label={`Toggle ${provider.name}`}
                    />
                  </TableCell>
                  <TableCell>
                    {provider.isDefault ? (
                      <Badge>Default</Badge>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busyId === provider.id}
                        onClick={() => handleSetDefault(provider)}
                      >
                        Set default
                      </Button>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={testingId === provider.id}
                        onClick={() => handleTest(provider)}
                        aria-label={`Test ${provider.name}`}
                      >
                        {testingId === provider.id ? (
                          <Loader className="h-4 w-4 animate-spin" />
                        ) : (
                          <Zap className="h-4 w-4" />
                        )}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => {
                          setEditing(provider);
                          setDialogOpen(true);
                        }}
                        aria-label={`Edit ${provider.name}`}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => setDeleting(provider)}
                        aria-label={`Delete ${provider.name}`}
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

      <ProviderFormDialog
        serverId={serverId}
        provider={editing}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onSaved={onChanged}
      />

      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete AI Provider?</AlertDialogTitle>
            <AlertDialogDescription>
              This will remove "{deleting?.name}" and any group rules pointing
              to it. Users routed through those rules will fall back to the
              default provider.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                handleDelete();
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
import type { AiProviderPublic } from "@/lib/db/ai-providers";
import {
  type AiProviderInput,
  type ChatProvider,
  createAiProviderAction,
  updateAiProviderAction,
} from "./actions";

export const PROVIDER_PRESETS = {
  openai: {
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    requiresApiKey: true,
    provider: "openai-compatible" as ChatProvider,
  },
  anthropic: {
    name: "Anthropic",
    baseUrl: "https://api.anthropic.com",
    defaultModel: "claude-3-5-sonnet-latest",
    requiresApiKey: true,
    provider: "anthropic" as ChatProvider,
  },
  gemini: {
    name: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-3.8-flash-high",
    requiresApiKey: true,
    provider: "gemini" as ChatProvider,
  },
  "together-ai": {
    name: "Together AI",
    baseUrl: "https://api.together.xyz/v1",
    defaultModel: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    requiresApiKey: true,
    provider: "openai-compatible" as ChatProvider,
  },
  fireworks: {
    name: "Fireworks AI",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    defaultModel: "accounts/fireworks/models/llama-v3p1-70b-instruct",
    requiresApiKey: true,
    provider: "openai-compatible" as ChatProvider,
  },
  groq: {
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    defaultModel: "llama-3.3-70b-versatile",
    requiresApiKey: true,
    provider: "openai-compatible" as ChatProvider,
  },
  openrouter: {
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "openai/gpt-4o-mini",
    requiresApiKey: true,
    provider: "openai-compatible" as ChatProvider,
  },
  ollama: {
    name: "Ollama",
    baseUrl: "http://localhost:11434/v1",
    defaultModel: "llama3.2",
    requiresApiKey: false,
    provider: "ollama" as ChatProvider,
  },
  "lm-studio": {
    name: "LM Studio",
    baseUrl: "http://localhost:1234/v1",
    defaultModel: "local-model",
    requiresApiKey: false,
    provider: "openai-compatible" as ChatProvider,
  },
  custom: {
    name: "Custom",
    baseUrl: "",
    defaultModel: "",
    requiresApiKey: false,
    provider: "openai-compatible" as ChatProvider,
  },
} as const;

export type PresetKey = keyof typeof PROVIDER_PRESETS;

export function detectProviderPreset(provider: {
  provider: string;
  baseUrl: string | null;
}): PresetKey {
  if (provider.provider === "anthropic") return "anthropic";
  if (provider.provider === "ollama") return "ollama";
  if (provider.provider === "gemini") return "gemini";

  const baseUrl = provider.baseUrl || "";
  for (const [key, preset] of Object.entries(PROVIDER_PRESETS)) {
    if (key !== "custom" && baseUrl === preset.baseUrl) {
      return key as PresetKey;
    }
  }
  return baseUrl ? "custom" : "openai";
}

interface ProviderFormDialogProps {
  serverId: number;
  provider: AiProviderPublic | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}

export function ProviderFormDialog({
  serverId,
  provider,
  open,
  onOpenChange,
  onSaved,
}: ProviderFormDialogProps) {
  const isEdit = provider !== null;

  const [name, setName] = useState("");
  const [selectedPreset, setSelectedPreset] = useState<PresetKey>("openai");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("");
  const [maxTokens, setMaxTokens] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [isDefault, setIsDefault] = useState(false);
  const [providerType, setProviderType] =
    useState<ChatProvider>("openai-compatible");
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (provider) {
      setName(provider.name);
      setSelectedPreset(detectProviderPreset(provider));
      setBaseUrl(provider.baseUrl ?? "");
      setApiKey("");
      setModel(provider.model);
      setMaxTokens(provider.maxTokens?.toString() ?? "");
      setEnabled(provider.enabled);
      setIsDefault(provider.isDefault);
      setProviderType(provider.provider as ChatProvider);
    } else {
      setName("");
      setSelectedPreset("openai");
      setBaseUrl(PROVIDER_PRESETS.openai.baseUrl);
      setApiKey("");
      setModel(PROVIDER_PRESETS.openai.defaultModel);
      setMaxTokens("");
      setEnabled(true);
      setIsDefault(false);
      setProviderType("openai-compatible");
    }
  }, [open, provider]);

  const handlePresetChange = (preset: PresetKey) => {
    setSelectedPreset(preset);
    const presetConfig = PROVIDER_PRESETS[preset];
    if (preset === "custom") {
      setProviderType("openai-compatible");
    } else {
      setBaseUrl(presetConfig.baseUrl);
      setModel(presetConfig.defaultModel);
      setProviderType(presetConfig.provider);
    }
  };

  const handleSave = async () => {
    setIsSaving(true);
    const input: AiProviderInput = {
      name: name.trim(),
      provider: providerType,
      baseUrl: baseUrl.trim() || null,
      apiKey: apiKey.trim() || undefined,
      model: model.trim(),
      isDefault,
      enabled,
      maxTokens:
        maxTokens.trim() !== "" ? Number.parseInt(maxTokens, 10) : null,
    };

    try {
      if (isEdit && provider) {
        await updateAiProviderAction(serverId, provider.id, input);
        toast.success(`Provider "${input.name}" updated`);
      } else {
        await createAiProviderAction(serverId, input);
        toast.success(`Provider "${input.name}" created`);
      }
      onOpenChange(false);
      onSaved();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to save provider",
      );
    } finally {
      setIsSaving(false);
    }
  };

  const parsedMaxTokens =
    maxTokens.trim() === "" ? null : Number.parseInt(maxTokens, 10);
  const maxTokensValid =
    parsedMaxTokens === null ||
    (Number.isInteger(parsedMaxTokens) && parsedMaxTokens > 0);
  const canSave =
    name.trim() !== "" && model.trim() !== "" && maxTokensValid && !isSaving;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? "Edit AI Provider" : "Add AI Provider"}
          </DialogTitle>
          <DialogDescription>
            Named providers can be assigned to users through authentik group
            rules, or serve as the default fallback.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="provider-name">Name</Label>
            <Input
              id="provider-name"
              placeholder="e.g. Fast OpenAI, Local Ollama"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="provider-preset">Preset</Label>
            <Select
              value={selectedPreset}
              onValueChange={(value: PresetKey) => handlePresetChange(value)}
            >
              <SelectTrigger id="provider-preset">
                <SelectValue placeholder="Select preset" />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(PROVIDER_PRESETS).map(([key, preset]) => (
                  <SelectItem key={key} value={key}>
                    {preset.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="provider-base-url">Base URL</Label>
            <Input
              id="provider-base-url"
              placeholder="https://api.openai.com/v1"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="provider-api-key">
              API Key{" "}
              {!PROVIDER_PRESETS[selectedPreset].requiresApiKey && "(Optional)"}
            </Label>
            <Input
              id="provider-api-key"
              type="password"
              placeholder={
                isEdit && provider.hasApiKey
                  ? "Saved; enter it again if you change the provider or URL"
                  : PROVIDER_PRESETS[selectedPreset].requiresApiKey
                    ? "Required"
                    : "Optional"
              }
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="provider-model">Model</Label>
            <Input
              id="provider-model"
              placeholder="gpt-4o-mini"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="provider-max-tokens">Max Tokens (Optional)</Label>
            <Input
              id="provider-max-tokens"
              type="number"
              min={1}
              placeholder="No limit"
              value={maxTokens}
              onChange={(e) => setMaxTokens(e.target.value)}
            />
            {!maxTokensValid && (
              <p className="text-xs text-destructive">
                Max tokens must be a positive integer
              </p>
            )}
          </div>

          <div className="flex items-center justify-between">
            <Label htmlFor="provider-enabled">Enabled</Label>
            <Switch
              id="provider-enabled"
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>

          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <Label htmlFor="provider-default">Default fallback</Label>
              <p className="text-xs text-muted-foreground">
                Used when no group rule matches a user
              </p>
            </div>
            <Switch
              id="provider-default"
              checked={isDefault}
              onCheckedChange={setIsDefault}
            />
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button type="button" onClick={handleSave} disabled={!canSave}>
            {isSaving ? "Saving..." : isEdit ? "Save Changes" : "Add Provider"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

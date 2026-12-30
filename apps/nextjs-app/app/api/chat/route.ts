import {
  convertToModelMessages,
  stepCountIs,
  streamText,
  type UIMessage,
} from "ai";
import type { NextRequest } from "next/server";
import { buildChatSystemPrompt } from "@/lib/ai/chat-prompt";
import { createChatModel } from "@/lib/ai/providers";
import { resolveChatProviderForUser } from "@/lib/ai/resolve-provider";
import { createAgentTools, type ToolGroup } from "@/lib/ai/tools";
import { requireAuth } from "@/lib/api-auth";
import { getServerWithSecrets } from "@/lib/db/server";
import { formatLocalDate } from "@/lib/timezone";

export const maxDuration = 60;

function errorHandler(error: unknown): string {
  if (error == null) {
    return "unknown error";
  }
  if (typeof error === "string") {
    return error;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return JSON.stringify(error);
}

export async function POST(req: NextRequest) {
  try {
    const { messages, serverId }: { messages: UIMessage[]; serverId: string } =
      await req.json();

    if (!serverId) {
      return new Response(JSON.stringify({ error: "Server ID is required" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      });
    }

    const auth = await requireAuth(req, serverId);
    if (auth.error) {
      return auth.error;
    }
    const { session } = auth;

    const server = await getServerWithSecrets({ serverId });

    if (!server) {
      return new Response(JSON.stringify({ error: "Server not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    const resolved = await resolveChatProviderForUser({
      serverId: server.id,
      userId: session.id,
    });

    if (!resolved) {
      return new Response(
        JSON.stringify({
          error:
            "AI Chat is not available for your account. Please ask an administrator to configure it in Settings > AI Chat.",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }

    const model = createChatModel(resolved.config);

    if (!model) {
      return new Response(
        JSON.stringify({
          error:
            "AI Chat not configured. Please configure it in Settings > AI Chat.",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }

    const seerrConfig =
      server.seerrEnabled && server.seerrInternalUrl && server.seerrApiKey
        ? {
            baseUrl: server.seerrInternalUrl,
            publicUrl: server.seerrUrl,
            apiKey: server.seerrApiKey,
          }
        : null;

    const toolGroups: ToolGroup[] = [
      "library",
      "recommendations",
      "watchlists",
      ...(seerrConfig
        ? (["seerr_search", "seerr_request"] as ToolGroup[])
        : []),
    ];

    const tools = createAgentTools({
      serverId: server.id,
      userId: session.id,
      userName: session.name,
      isAdmin: session.isAdmin,
      allowedToolGroups: toolGroups,
      seerrConfig,
    });
    const convertedMessages = await convertToModelMessages(messages);

    const result = streamText({
      model,
      system: `${buildChatSystemPrompt({ canRequestMedia: seerrConfig !== null })}
      
Current user context:
- Name: ${session.name}
- ID: ${session.id}
- Today: ${formatLocalDate(new Date(), "yyyy-MM-dd, EEEE", server.timezone)} (${server.timezone})
`,
      messages: convertedMessages,
      tools,
      stopWhen: stepCountIs(8),
      onError: ({ error }) => {
        console.error("[Chat API] Stream error:", error);
      },
    });

    const response = result.toUIMessageStreamResponse({
      onError: errorHandler,
    });
    // Header values are Latin-1 only; names can be any text.
    response.headers.set(
      "X-Streamystats-AI-Provider",
      encodeURIComponent(resolved.name),
    );
    response.headers.set(
      "X-Streamystats-AI-Model",
      encodeURIComponent(resolved.model),
    );
    return response;
  } catch (error) {
    console.error("[Chat API] Error:", error);
    return new Response(
      JSON.stringify({
        error: error instanceof Error ? error.message : "An error occurred",
      }),
      { status: 500, headers: { "Content-Type": "application/json" } },
    );
  }
}

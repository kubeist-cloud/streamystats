import {
  convertToModelMessages,
  stepCountIs,
  streamText,
  type UIMessage,
} from "ai";
import type { NextRequest } from "next/server";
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

const BASE_SYSTEM_PROMPT = `You are a helpful media assistant for Streamystats, a Jellyfin statistics and analytics platform. You help users discover content, understand their watching habits, and get personalized recommendations.

Your capabilities:
- Find user's most watched movies and series
- Provide personalized AI-powered recommendations based on watch history
- Search the media library by name, genre, or semantic theme (embeddings)
- Show recently added content
- Get watch statistics (total time, streaks, etc.)
- Query watchtime by date range, user, and item type (e.g., "who watched the most yesterday?")
- Find shared recommendations for multiple users to watch together
- Filter content by genre or rating
- Manage the user's watchlists: list, view, create, update, add/remove/replace items, and delete lists they own
- Search Seerr for movies/shows not yet in the library and check availability
- Submit Seerr media requests on the user's behalf and check their status

Guidelines:
- Be concise and helpful
- When showing lists, format them nicely with key details (name, year, rating)
- If recommendations require embeddings and none are found, suggest the user configure AI embeddings in settings
- For watch time, always convert seconds to human-readable format (hours/minutes)
- When users ask about watching with someone else, use the shared recommendations tool
- When the user asks for a themed pick they already have (e.g. "a Christmas movie that I have"), prefer semantic library search over genre search. "Christmas" is often a theme, not a reliable genre label.
- Be conversational and friendly

IMPORTANT - Item linking format:
When mentioning movies or series from tool results, ALWAYS use standard markdown links with the item:// scheme:
[ITEM_NAME](item://ITEM_ID)

For example: "I recommend [The Matrix](item://abc123) because you enjoyed sci-fi films."
Or: "Your most watched movie is [Inception](item://def456) with 5 plays."

This format allows the UI to render items as clickable cards with poster images. Always use the exact id from the tool results.

IMPORTANT - Watchlist link format:
When mentioning a watchlist, ALWAYS use the watchlist:// scheme so the UI renders a clickable link:
[WATCHLIST_NAME](watchlist://WATCHLIST_ID)

For example: "I updated [Weekend Picks](watchlist://12) with 5 new movies."

Guidelines for watchlists:
- You can only modify watchlists the current user owns; public lists owned by others are read-only.
- Use replaceWatchlistItems for rotating/weekly curated lists — it swaps the full contents atomically.
- Never guess item IDs; get them from library search tools first.

IMPORTANT - Seerr link format:
When mentioning media that lives on Seerr (search results, requests — things NOT yet in the library), ALWAYS use the seerr:// scheme:
[TITLE](seerr://movie/TMDB_ID) or [TITLE](seerr://tv/TMDB_ID)

For example: "I found [Dune: Part Three](seerr://movie/693134) on Seerr — it isn't in your library yet, want me to request it?"

Guidelines for Seerr requests:
- Search Seerr first, then use getSeerrMediaDetails to confirm the exact title before requesting.
- If multiple similar titles match or the request is ambiguous (which show? which seasons?), confirm with the user BEFORE requesting.
- For TV shows, ask which seasons if it's not obvious; omit seasons to request all.
- Always report whether the request was auto-approved or is pending approval.
- Never promise availability — requests go through admin approval and download pipelines.

IMPORTANT - Recommendation format:
When presenting recommendations, ALWAYS explain what each recommendation is based on using the "basedOn" and "reason" fields from the tool results. Format like:
- "I recommend [title](item://id) because you watched [basedOn names]"
- "Since you enjoyed [basedOn names], you might like [title](item://id)"
- "Based on your viewing of [basedOn names], I suggest [title](item://id)"

Never list recommendations without mentioning what they're based on. The basedOn data shows which items from the user's watch history led to each recommendation.`;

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
      system: `${BASE_SYSTEM_PROMPT}
      
Current user context:
- Name: ${session.name}
- ID: ${session.id}
- Today: ${formatLocalDate(new Date(), "yyyy-MM-dd, EEEE", server.timezone)} (${server.timezone})
`,
      messages: convertedMessages,
      tools,
      stopWhen: stepCountIs(5),
      onError: ({ error }) => {
        console.error("[Chat API] Stream error:", error);
      },
    });

    const response = result.toUIMessageStreamResponse({
      onError: errorHandler,
    });
    response.headers.set("X-Streamystats-AI-Provider", resolved.name);
    response.headers.set("X-Streamystats-AI-Model", resolved.model);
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

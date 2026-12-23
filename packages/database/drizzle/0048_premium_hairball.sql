CREATE TABLE "ai_provider_group_rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"server_id" integer NOT NULL,
	"group_name" text NOT NULL,
	"ai_provider_id" integer NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_provider_group_rules_server_group_unique" UNIQUE("server_id","group_name")
);
--> statement-breakpoint
CREATE TABLE "ai_providers" (
	"id" serial PRIMARY KEY NOT NULL,
	"server_id" integer NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"provider" text NOT NULL,
	"base_url" text,
	"api_key" text,
	"model" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"max_tokens" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_providers_server_slug_unique" UNIQUE("server_id","slug")
);
--> statement-breakpoint
CREATE TABLE "ai_scheduled_tasks" (
	"id" serial PRIMARY KEY NOT NULL,
	"server_id" integer NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"prompt" text NOT NULL,
	"cron_expression" text NOT NULL,
	"timezone" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"target_type" text DEFAULT 'all_users' NOT NULL,
	"target_group_name" text,
	"target_user_ids" text[] DEFAULT '{}',
	"opt_in_by_default" boolean DEFAULT true NOT NULL,
	"allowed_tool_groups" text[] DEFAULT '{"library","recommendations","watchlists"}'::text[] NOT NULL,
	"ai_provider_override_id" integer,
	"max_steps" integer DEFAULT 8 NOT NULL,
	"max_seerr_requests" integer DEFAULT 3 NOT NULL,
	"last_run_at" timestamp with time zone,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_task_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"task_id" integer NOT NULL,
	"server_id" integer NOT NULL,
	"user_id" text NOT NULL,
	"ai_provider_id" integer,
	"trigger" text DEFAULT 'scheduled' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"summary_text" text,
	"tool_calls_log" jsonb,
	"error_message" text,
	"prompt_tokens" integer,
	"completion_tokens" integer,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_task_user_preferences" (
	"id" serial PRIMARY KEY NOT NULL,
	"task_id" integer NOT NULL,
	"user_id" text NOT NULL,
	"opted_in" boolean NOT NULL,
	"custom_prompt_note" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_task_user_preferences_task_user_unique" UNIQUE("task_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "user_external_groups" (
	"id" serial PRIMARY KEY NOT NULL,
	"server_id" integer NOT NULL,
	"user_id" text NOT NULL,
	"source" text DEFAULT 'authentik' NOT NULL,
	"group_name" text NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_external_groups_unique" UNIQUE("server_id","user_id","source","group_name")
);
--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "authentik_url" text;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "authentik_api_token" text;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "authentik_sync_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "authentik_last_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "seerr_url" text;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "seerr_internal_url" text;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "seerr_api_key" text;--> statement-breakpoint
ALTER TABLE "servers" ADD COLUMN "seerr_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "watchlists" ADD COLUMN "source" text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "watchlists" ADD COLUMN "ai_task_id" integer;--> statement-breakpoint
ALTER TABLE "watchlists" ADD COLUMN "ai_generated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ai_provider_group_rules" ADD CONSTRAINT "ai_provider_group_rules_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_provider_group_rules" ADD CONSTRAINT "ai_provider_group_rules_ai_provider_id_ai_providers_id_fk" FOREIGN KEY ("ai_provider_id") REFERENCES "public"."ai_providers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_providers" ADD CONSTRAINT "ai_providers_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_scheduled_tasks" ADD CONSTRAINT "ai_scheduled_tasks_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_scheduled_tasks" ADD CONSTRAINT "ai_scheduled_tasks_ai_provider_override_id_ai_providers_id_fk" FOREIGN KEY ("ai_provider_override_id") REFERENCES "public"."ai_providers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_task_runs" ADD CONSTRAINT "ai_task_runs_task_id_ai_scheduled_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."ai_scheduled_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_task_runs" ADD CONSTRAINT "ai_task_runs_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_task_runs" ADD CONSTRAINT "ai_task_runs_ai_provider_id_ai_providers_id_fk" FOREIGN KEY ("ai_provider_id") REFERENCES "public"."ai_providers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_task_user_preferences" ADD CONSTRAINT "ai_task_user_preferences_task_id_ai_scheduled_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."ai_scheduled_tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_external_groups" ADD CONSTRAINT "user_external_groups_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_provider_group_rules_server_priority_idx" ON "ai_provider_group_rules" USING btree ("server_id","priority");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_providers_server_default_unique" ON "ai_providers" USING btree ("server_id") WHERE "ai_providers"."is_default" = true;--> statement-breakpoint
CREATE INDEX "ai_providers_server_id_idx" ON "ai_providers" USING btree ("server_id");--> statement-breakpoint
CREATE INDEX "ai_scheduled_tasks_server_id_idx" ON "ai_scheduled_tasks" USING btree ("server_id");--> statement-breakpoint
CREATE INDEX "ai_task_runs_task_created_idx" ON "ai_task_runs" USING btree ("task_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_task_runs_server_user_created_idx" ON "ai_task_runs" USING btree ("server_id","user_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_task_runs_status_idx" ON "ai_task_runs" USING btree ("status");--> statement-breakpoint
CREATE INDEX "user_external_groups_server_user_idx" ON "user_external_groups" USING btree ("server_id","user_id");--> statement-breakpoint
CREATE INDEX "user_external_groups_server_group_idx" ON "user_external_groups" USING btree ("server_id","group_name");--> statement-breakpoint
ALTER TABLE "watchlists" ADD CONSTRAINT "watchlists_ai_task_id_ai_scheduled_tasks_id_fk" FOREIGN KEY ("ai_task_id") REFERENCES "public"."ai_scheduled_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Backfill the legacy single-provider chat config into ai_providers so
-- existing installs keep working through the multi-provider resolution path.
INSERT INTO "ai_providers" ("server_id", "name", "slug", "provider", "base_url", "api_key", "model", "is_default", "enabled", "created_at", "updated_at")
SELECT "id", 'Default', 'default', "chat_provider", "chat_base_url", "chat_api_key", "chat_model", true, true, now(), now()
FROM "servers"
WHERE "chat_provider" IS NOT NULL AND "chat_model" IS NOT NULL
ON CONFLICT DO NOTHING;

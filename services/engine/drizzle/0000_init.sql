CREATE TABLE "a2a_task" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"context_id" uuid NOT NULL,
	"account_id" text,
	"investigation_id" uuid,
	"state" text NOT NULL,
	"text" text NOT NULL,
	"message_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "action" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"investigation_id" uuid NOT NULL,
	"type" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"label" text NOT NULL,
	"rationale" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'offered' NOT NULL,
	"actor_account_id" text,
	"result_url" text,
	"result_text" text,
	"error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"investigation_id" uuid,
	"actor" text NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_token" (
	"installation_id" text NOT NULL,
	"subject" text NOT NULL,
	"sealed" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "auth_token_installation_id_subject_pk" PRIMARY KEY("installation_id","subject")
);
--> statement-breakpoint
CREATE TABLE "change_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" text NOT NULL,
	"repo" text NOT NULL,
	"kind" text NOT NULL,
	"pr_id" integer,
	"commit" text NOT NULL,
	"parent_commit" text,
	"branch" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"author_name" text,
	"author_email" text,
	"author_account_id" text,
	"reviewers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"url" text,
	"merged_at" timestamp with time zone NOT NULL,
	"files" jsonb NOT NULL,
	"diff" text DEFAULT '' NOT NULL,
	"diff_truncated" boolean DEFAULT false NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple', regexp_replace(coalesce(title,'') || ' ' || coalesce(description,'') || ' ' || left(coalesce(diff,''), 200000), '[^a-zA-Z0-9_]+', ' ', 'g'))) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_turn" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"context_id" uuid NOT NULL,
	"role" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deployment" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"repo" text NOT NULL,
	"environment" text NOT NULL,
	"environment_type" text NOT NULL,
	"status" text NOT NULL,
	"commit" text,
	"url" text,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dossier" (
	"investigation_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"body" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dossier_investigation_id_version_pk" PRIMARY KEY("investigation_id","version")
);
--> statement-breakpoint
CREATE TABLE "evidence" (
	"investigation_id" uuid NOT NULL,
	"id" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"url" text,
	"observed_at" timestamp with time zone,
	"score" real,
	"data" jsonb NOT NULL,
	CONSTRAINT "evidence_investigation_id_id_pk" PRIMARY KEY("investigation_id","id")
);
--> statement-breakpoint
CREATE TABLE "investigation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"issue_id" text NOT NULL,
	"issue_key" text NOT NULL,
	"trigger" text NOT NULL,
	"actor_account_id" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"t0" timestamp with time zone,
	"brief" jsonb,
	"progress" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cost_usd" numeric(10, 6) DEFAULT 0 NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "signal_cluster" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"service" text,
	"symptom" text NOT NULL,
	"incident_key" text,
	"first_at" timestamp with time zone NOT NULL,
	"last_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "signal_ticket" (
	"tenant_id" uuid NOT NULL,
	"issue_id" text NOT NULL,
	"issue_key" text NOT NULL,
	"cluster_id" uuid,
	"signature" jsonb NOT NULL,
	"linked" boolean DEFAULT false NOT NULL,
	"reported_at" timestamp with time zone NOT NULL,
	CONSTRAINT "signal_ticket_tenant_id_issue_id_pk" PRIMARY KEY("tenant_id","issue_id")
);
--> statement-breakpoint
CREATE TABLE "tenant" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cloud_id" text NOT NULL,
	"installation_id" text NOT NULL,
	"jira_api_base" text NOT NULL,
	"confluence_api_base" text,
	"site_url" text,
	"agent_account_id" text,
	"bb_workspace_id" text,
	"bb_installation_id" text,
	"config" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace" (
	"id" text PRIMARY KEY NOT NULL,
	"installation_id" text NOT NULL,
	"api_base" text NOT NULL,
	"slug" text,
	"link_code" text,
	"link_code_expires_at" timestamp with time zone,
	"backfilled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "a2a_task" ADD CONSTRAINT "a2a_task_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "a2a_task" ADD CONSTRAINT "a2a_task_investigation_id_investigation_id_fk" FOREIGN KEY ("investigation_id") REFERENCES "public"."investigation"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action" ADD CONSTRAINT "action_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "action" ADD CONSTRAINT "action_investigation_id_investigation_id_fk" FOREIGN KEY ("investigation_id") REFERENCES "public"."investigation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_turn" ADD CONSTRAINT "chat_turn_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dossier" ADD CONSTRAINT "dossier_investigation_id_investigation_id_fk" FOREIGN KEY ("investigation_id") REFERENCES "public"."investigation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_investigation_id_investigation_id_fk" FOREIGN KEY ("investigation_id") REFERENCES "public"."investigation"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "investigation" ADD CONSTRAINT "investigation_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signal_cluster" ADD CONSTRAINT "signal_cluster_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signal_ticket" ADD CONSTRAINT "signal_ticket_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signal_ticket" ADD CONSTRAINT "signal_ticket_cluster_id_signal_cluster_id_fk" FOREIGN KEY ("cluster_id") REFERENCES "public"."signal_cluster"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "a2a_task_context" ON "a2a_task" USING btree ("tenant_id","context_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "action_idempotency" ON "action" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "action_investigation" ON "action" USING btree ("investigation_id");--> statement-breakpoint
CREATE INDEX "audit_event_investigation" ON "audit_event" USING btree ("tenant_id","investigation_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "change_event_commit" ON "change_event" USING btree ("workspace_id","repo","commit");--> statement-breakpoint
CREATE INDEX "change_event_recent" ON "change_event" USING btree ("workspace_id","repo","merged_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "change_event_search" ON "change_event" USING gin ("search");--> statement-breakpoint
CREATE INDEX "chat_turn_context" ON "chat_turn" USING btree ("context_id","created_at");--> statement-breakpoint
CREATE INDEX "deployment_recent" ON "deployment" USING btree ("workspace_id","repo","at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "investigation_issue" ON "investigation" USING btree ("tenant_id","issue_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "investigation_one_active" ON "investigation" USING btree ("tenant_id","issue_id") WHERE status in ('queued','running');--> statement-breakpoint
CREATE INDEX "signal_cluster_open" ON "signal_cluster" USING btree ("tenant_id","last_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "signal_ticket_cluster" ON "signal_ticket" USING btree ("cluster_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_cloud_id" ON "tenant" USING btree ("cloud_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tenant_bb_workspace" ON "tenant" USING btree ("bb_workspace_id");
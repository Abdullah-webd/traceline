CREATE TABLE "sample_incident" (
	"tenant_id" uuid NOT NULL,
	"issue_id" text NOT NULL,
	"issue_key" text NOT NULL,
	"scenario" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"report_keys" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sample_incident_tenant_id_issue_id_pk" PRIMARY KEY("tenant_id","issue_id")
);
--> statement-breakpoint
ALTER TABLE "sample_incident" ADD CONSTRAINT "sample_incident_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sample_incident_created" ON "sample_incident" USING btree ("tenant_id","created_at");
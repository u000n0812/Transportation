CREATE TABLE "driver_replacements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"date" date NOT NULL,
	"from_driver_id" uuid NOT NULL,
	"from_route_id" uuid NOT NULL,
	"to_driver_id" uuid,
	"to_route_id" uuid,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"reason" text NOT NULL,
	"escalate_at" timestamp with time zone NOT NULL,
	"requested_by" uuid,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fee_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"effective_from" timestamp with time zone NOT NULL,
	"mode" text DEFAULT 'RATE' NOT NULL,
	"base_rate" double precision NOT NULL,
	"early_confirm_days" integer DEFAULT 2 NOT NULL,
	"early_confirm_discount" double precision DEFAULT 0 NOT NULL,
	"round_trip_discount" double precision DEFAULT 0 NOT NULL,
	"min_pay_per_job_krw" integer DEFAULT 0 NOT NULL,
	"min_pay_per_hour_krw" integer DEFAULT 0 NOT NULL,
	"subscription_monthly_krw" integer DEFAULT 0 NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "fee_policy_id" uuid;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "driver_fee_rate" double precision;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "driver_pay_krw" integer;--> statement-breakpoint
ALTER TABLE "driver_payouts" ADD COLUMN "gross_krw" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "driver_payouts" ADD COLUMN "fee_krw" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "driver_replacements" ADD CONSTRAINT "driver_replacements_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "driver_replacements" ADD CONSTRAINT "driver_replacements_from_driver_id_drivers_id_fk" FOREIGN KEY ("from_driver_id") REFERENCES "public"."drivers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "driver_replacements" ADD CONSTRAINT "driver_replacements_from_route_id_routes_id_fk" FOREIGN KEY ("from_route_id") REFERENCES "public"."routes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "driver_replacements" ADD CONSTRAINT "driver_replacements_to_driver_id_drivers_id_fk" FOREIGN KEY ("to_driver_id") REFERENCES "public"."drivers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "driver_replacements" ADD CONSTRAINT "driver_replacements_to_route_id_routes_id_fk" FOREIGN KEY ("to_route_id") REFERENCES "public"."routes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "driver_replacements_open_uq" ON "driver_replacements" USING btree ("booking_id") WHERE "driver_replacements"."status" IN ('OPEN','ESCALATED');--> statement-breakpoint
CREATE INDEX "driver_replacements_date_idx" ON "driver_replacements" USING btree ("date","status");--> statement-breakpoint
CREATE INDEX "fee_policies_effective_idx" ON "fee_policies" USING btree ("effective_from");
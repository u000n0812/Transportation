CREATE TYPE "public"."return_pickup_status" AS ENUM('SCHEDULED', 'PICKED_UP', 'COMPLETED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."settlement_status" AS ENUM('DRAFT', 'CONFIRMED', 'INVOICED');--> statement-breakpoint
CREATE TABLE "rate_limit_buckets" (
	"key" text PRIMARY KEY NOT NULL,
	"count" integer NOT NULL,
	"reset_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "return_pickups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shipment_id" uuid NOT NULL,
	"slot_id" uuid NOT NULL,
	"pickup_date" date NOT NULL,
	"window_start" text NOT NULL,
	"window_end" text NOT NULL,
	"zone" text NOT NULL,
	"units" integer NOT NULL,
	"status" "return_pickup_status" DEFAULT 'SCHEDULED' NOT NULL,
	"reason" text,
	"team_note" text,
	"requested_by" uuid,
	"picked_up_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settlement_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"settlement_id" uuid NOT NULL,
	"shipment_id" uuid NOT NULL,
	"booking_id" uuid,
	"shipment_code" text NOT NULL,
	"merchant_order_no" text,
	"delivered_at" timestamp with time zone NOT NULL,
	"customer_paid_krw" integer DEFAULT 0 NOT NULL,
	"refunded_krw" integer DEFAULT 0 NOT NULL,
	"merchant_subsidy_krw" integer DEFAULT 0 NOT NULL,
	"merchant_fee_krw" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"merchant_id" uuid NOT NULL,
	"period" text NOT NULL,
	"status" "settlement_status" DEFAULT 'DRAFT' NOT NULL,
	"delivered_count" integer DEFAULT 0 NOT NULL,
	"customer_paid_krw" integer DEFAULT 0 NOT NULL,
	"refunded_krw" integer DEFAULT 0 NOT NULL,
	"merchant_subsidy_krw" integer DEFAULT 0 NOT NULL,
	"merchant_fee_krw" integer DEFAULT 0 NOT NULL,
	"merchant_bill_krw" integer DEFAULT 0 NOT NULL,
	"contract_snapshot" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"note" text,
	"created_by" uuid,
	"confirmed_at" timestamp with time zone,
	"confirmed_by" uuid,
	"invoiced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "dedupe_key" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "max_attempts" integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "finished_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "totp_secret_enc" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "totp_enabled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "totp_last_step" integer;--> statement-breakpoint
ALTER TABLE "return_pickups" ADD CONSTRAINT "return_pickups_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_pickups" ADD CONSTRAINT "return_pickups_slot_id_delivery_slots_id_fk" FOREIGN KEY ("slot_id") REFERENCES "public"."delivery_slots"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_lines" ADD CONSTRAINT "settlement_lines_settlement_id_settlements_id_fk" FOREIGN KEY ("settlement_id") REFERENCES "public"."settlements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_lines" ADD CONSTRAINT "settlement_lines_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlement_lines" ADD CONSTRAINT "settlement_lines_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "settlements" ADD CONSTRAINT "settlements_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rate_limit_reset_idx" ON "rate_limit_buckets" USING btree ("reset_at");--> statement-breakpoint
CREATE INDEX "return_pickups_date_idx" ON "return_pickups" USING btree ("pickup_date","status");--> statement-breakpoint
CREATE UNIQUE INDEX "return_pickups_one_active_uq" ON "return_pickups" USING btree ("shipment_id") WHERE status IN ('SCHEDULED','PICKED_UP');--> statement-breakpoint
CREATE UNIQUE INDEX "settlement_lines_shipment_uq" ON "settlement_lines" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX "settlement_lines_settlement_idx" ON "settlement_lines" USING btree ("settlement_id");--> statement-breakpoint
CREATE UNIQUE INDEX "settlements_merchant_period_uq" ON "settlements" USING btree ("merchant_id","period");--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_dedupe_active_uq" ON "jobs" USING btree ("dedupe_key") WHERE status IN ('PENDING','RUNNING') AND dedupe_key IS NOT NULL;
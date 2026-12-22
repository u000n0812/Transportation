CREATE TYPE "public"."pickup_status" AS ENUM('REQUESTED', 'PICKED_UP', 'FAILED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."stop_kind" AS ENUM('DELIVERY', 'PICKUP');--> statement-breakpoint
CREATE TABLE "inbound_pickups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shipment_id" uuid NOT NULL,
	"merchant_id" uuid NOT NULL,
	"pickup_date" date NOT NULL,
	"window_start" text NOT NULL,
	"window_end" text NOT NULL,
	"road_address" text NOT NULL,
	"detail_enc" text,
	"district" text NOT NULL,
	"zone" text NOT NULL,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"status" "pickup_status" DEFAULT 'REQUESTED' NOT NULL,
	"fail_note" text,
	"requested_by" uuid,
	"picked_up_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "route_stops" ADD COLUMN "kind" "stop_kind" DEFAULT 'DELIVERY' NOT NULL;--> statement-breakpoint
ALTER TABLE "route_stops" ADD COLUMN "pickup_id" uuid;--> statement-breakpoint
ALTER TABLE "routes" ADD COLUMN "planned_empty_km" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "routes" ADD COLUMN "baseline_empty_km" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "inbound_pickups" ADD CONSTRAINT "inbound_pickups_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_pickups" ADD CONSTRAINT "inbound_pickups_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbound_pickups_date_idx" ON "inbound_pickups" USING btree ("pickup_date","status");--> statement-breakpoint
CREATE UNIQUE INDEX "inbound_pickups_one_open_uq" ON "inbound_pickups" USING btree ("shipment_id") WHERE status IN ('REQUESTED','PICKED_UP');--> statement-breakpoint
ALTER TABLE "route_stops" ADD CONSTRAINT "route_stops_pickup_id_inbound_pickups_id_fk" FOREIGN KEY ("pickup_id") REFERENCES "public"."inbound_pickups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "route_stops" ADD CONSTRAINT "route_stops_pickup_ref_ck" CHECK ("route_stops"."kind" = 'DELIVERY' OR "route_stops"."pickup_id" IS NOT NULL);
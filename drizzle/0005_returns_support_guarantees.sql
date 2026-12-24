ALTER TYPE "public"."claim_type" ADD VALUE 'QUALITY_DEFECT';--> statement-breakpoint
ALTER TYPE "public"."claim_type" ADD VALUE 'NOT_RECEIVED';--> statement-breakpoint
CREATE TABLE "extra_charges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"route_stop_id" uuid NOT NULL,
	"rule_code" text NOT NULL,
	"label" text NOT NULL,
	"quantity" integer NOT NULL,
	"amount_krw" integer NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'PROPOSED' NOT NULL,
	"payment_id" uuid,
	"created_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "return_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"shipment_id" uuid NOT NULL,
	"booking_id" uuid,
	"reason" text NOT NULL,
	"description" text,
	"cost_bearer" text NOT NULL,
	"customer_fee_krw" integer NOT NULL,
	"desired_pickup_date" date,
	"status" text DEFAULT 'REQUESTED' NOT NULL,
	"refunded_delivery_krw" integer DEFAULT 0 NOT NULL,
	"created_by_role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "return_requests_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "support_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"author" text NOT NULL,
	"author_user_id" uuid,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "support_tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"shipment_id" uuid,
	"merchant_id" uuid,
	"driver_id" uuid,
	"requester" text NOT NULL,
	"category" text NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"first_responded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_tickets_code_unique" UNIQUE("code")
);
--> statement-breakpoint
DROP INDEX "driver_payouts_booking_uq";--> statement-breakpoint
ALTER TABLE "driver_payouts" ALTER COLUMN "booking_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "driver_payouts" ALTER COLUMN "payment_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "policy_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "responsibility" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "remedy" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "compensation_krw" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "merchant_response" text;--> statement-breakpoint
ALTER TABLE "claims" ADD COLUMN "merchant_responded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "driver_payouts" ADD COLUMN "kind" text DEFAULT 'DELIVERY' NOT NULL;--> statement-breakpoint
ALTER TABLE "driver_payouts" ADD COLUMN "ref_id" uuid;--> statement-breakpoint
UPDATE "driver_payouts" SET "ref_id" = "booking_id";--> statement-breakpoint
ALTER TABLE "driver_payouts" ALTER COLUMN "ref_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "purpose" text DEFAULT 'BOOKING' NOT NULL;--> statement-breakpoint
ALTER TABLE "proofs_of_delivery" ADD COLUMN "items_confirmed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "route_stops" ADD COLUMN "eta_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "route_stops" ADD COLUMN "eta_notified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "route_stops" ADD COLUMN "late_flagged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "extra_charges" ADD CONSTRAINT "extra_charges_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extra_charges" ADD CONSTRAINT "extra_charges_route_stop_id_route_stops_id_fk" FOREIGN KEY ("route_stop_id") REFERENCES "public"."route_stops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extra_charges" ADD CONSTRAINT "extra_charges_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_ticket_id_support_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."support_tickets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_merchant_id_merchants_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "public"."merchants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_driver_id_drivers_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."drivers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "extra_charges_booking_idx" ON "extra_charges" USING btree ("booking_id");--> statement-breakpoint
CREATE UNIQUE INDEX "extra_charges_open_uq" ON "extra_charges" USING btree ("route_stop_id","rule_code") WHERE "extra_charges"."status" IN ('PROPOSED','APPROVED');--> statement-breakpoint
CREATE UNIQUE INDEX "return_requests_open_uq" ON "return_requests" USING btree ("shipment_id") WHERE "return_requests"."status" = 'REQUESTED';--> statement-breakpoint
CREATE INDEX "support_messages_ticket_idx" ON "support_messages" USING btree ("ticket_id","created_at");--> statement-breakpoint
CREATE INDEX "support_tickets_status_idx" ON "support_tickets" USING btree ("status","due_at");--> statement-breakpoint
CREATE INDEX "support_tickets_shipment_idx" ON "support_tickets" USING btree ("shipment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "driver_payouts_ref_uq" ON "driver_payouts" USING btree ("kind","ref_id");--> statement-breakpoint
CREATE INDEX "driver_payouts_booking_idx" ON "driver_payouts" USING btree ("booking_id");
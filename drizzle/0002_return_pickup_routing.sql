CREATE TYPE "public"."stop_kind" AS ENUM('DELIVERY', 'PICKUP');--> statement-breakpoint
ALTER TABLE "route_stops" ADD COLUMN "kind" "stop_kind" DEFAULT 'DELIVERY' NOT NULL;--> statement-breakpoint
ALTER TABLE "route_stops" ADD COLUMN "return_pickup_id" uuid;--> statement-breakpoint
ALTER TABLE "route_stops" ADD CONSTRAINT "route_stops_return_pickup_id_return_pickups_id_fk" FOREIGN KEY ("return_pickup_id") REFERENCES "public"."return_pickups"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "route_stops" ADD CONSTRAINT "route_stops_pickup_ref_ck" CHECK ("route_stops"."kind" = 'DELIVERY' OR "route_stops"."return_pickup_id" IS NOT NULL);
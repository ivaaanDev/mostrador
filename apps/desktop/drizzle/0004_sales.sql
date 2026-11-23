CREATE TABLE `sale_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`sale_id` text NOT NULL,
	`position` integer NOT NULL,
	`ticket_line_id` text NOT NULL,
	`product_id` text,
	`code` text,
	`description` text NOT NULL,
	`unit` text NOT NULL,
	`price_mode` text NOT NULL,
	`unit_price_cents` integer NOT NULL,
	`qty` integer NOT NULL,
	`fixed_amount_cents` integer,
	`discount_cents` integer DEFAULT 0 NOT NULL,
	`amount_cents` integer NOT NULL,
	`cost_cents` integer,
	`cost_total_cents` integer,
	FOREIGN KEY (`sale_id`) REFERENCES `sales`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "sale_lines_qty_ck" CHECK("sale_lines"."qty" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sale_lines_sale_position_uq` ON `sale_lines` (`sale_id`,`position`);--> statement-breakpoint
CREATE INDEX `sale_lines_product_idx` ON `sale_lines` (`product_id`);--> statement-breakpoint
CREATE TABLE `sales` (
	`id` text PRIMARY KEY NOT NULL,
	`folio` integer NOT NULL,
	`device_id` text NOT NULL,
	`ticket_id` text NOT NULL,
	`business_date` text NOT NULL,
	`cash_session_id` text NOT NULL,
	`operator_id` text NOT NULL,
	`total_cents` integer NOT NULL,
	`rounding_cents` integer DEFAULT 0 NOT NULL,
	`paid_cents` integer NOT NULL,
	`change_cents` integer NOT NULL,
	`notes` text,
	`status` text DEFAULT 'cobrada' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`cash_session_id`) REFERENCES `cash_sessions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`operator_id`) REFERENCES `operators`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "sales_total_ck" CHECK("sales"."total_cents" >= 0),
	CONSTRAINT "sales_status_ck" CHECK("sales"."status" IN ('cobrada', 'cancelada')),
	CONSTRAINT "sales_paid_ck" CHECK("sales"."paid_cents" >= "sales"."total_cents" + "sales"."rounding_cents"),
	CONSTRAINT "sales_change_ck" CHECK("sales"."change_cents" = "sales"."paid_cents" - ("sales"."total_cents" + "sales"."rounding_cents"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sales_device_folio_uq` ON `sales` (`device_id`,`folio`);--> statement-breakpoint
CREATE UNIQUE INDEX `sales_ticket_uq` ON `sales` (`ticket_id`);--> statement-breakpoint
CREATE INDEX `sales_business_date_idx` ON `sales` (`business_date`);--> statement-breakpoint
CREATE INDEX `sales_cash_session_idx` ON `sales` (`cash_session_id`);
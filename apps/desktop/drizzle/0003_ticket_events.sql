CREATE TABLE `ticket_events` (
	`id` text PRIMARY KEY NOT NULL,
	`ticket_id` text NOT NULL,
	`line_id` text,
	`business_date` text NOT NULL,
	`type` text NOT NULL,
	`source` text NOT NULL,
	`product_id` text,
	`description` text NOT NULL,
	`code` text,
	`qty` integer NOT NULL,
	`unit_price_cents` integer NOT NULL,
	`previous_unit_price_cents` integer,
	`amount_cents` integer NOT NULL,
	`operator_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`operator_id`) REFERENCES `operators`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ticket_events_day_operator_idx` ON `ticket_events` (`business_date`,`operator_id`);--> statement-breakpoint
CREATE INDEX `ticket_events_ticket_idx` ON `ticket_events` (`ticket_id`,`created_at`);--> statement-breakpoint
-- ticket_events solo se agrega. Estos triggers no están en el snapshot de Drizzle: si una migración
-- reconstruye la tabla, hay que volver a crearlos (docs/TRAMPAS.md).
CREATE TRIGGER `ticket_events_no_update` BEFORE UPDATE ON `ticket_events`
BEGIN
	SELECT RAISE(ABORT, 'ticket_events solo se agrega: no se edita');
END;--> statement-breakpoint
CREATE TRIGGER `ticket_events_no_delete` BEFORE DELETE ON `ticket_events`
BEGIN
	SELECT RAISE(ABORT, 'ticket_events solo se agrega: no se borra');
END;--> statement-breakpoint
-- Los borradores del esqueleto guardaban el código escaneado como producto. Ya no sirven.
DELETE FROM `drafts`;

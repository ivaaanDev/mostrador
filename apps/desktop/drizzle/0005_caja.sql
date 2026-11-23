CREATE TABLE `cash_movements` (
	`id` text PRIMARY KEY NOT NULL,
	`cash_session_id` text NOT NULL,
	`type` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`reason` text NOT NULL,
	`operator_id` text NOT NULL,
	`business_date` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`cash_session_id`) REFERENCES `cash_sessions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`operator_id`) REFERENCES `operators`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "cash_movements_type_ck" CHECK("cash_movements"."type" IN ('entrada', 'salida')),
	CONSTRAINT "cash_movements_amount_ck" CHECK("cash_movements"."amount_cents" > 0),
	CONSTRAINT "cash_movements_reason_ck" CHECK(length("cash_movements"."reason") BETWEEN 1 AND 120)
);
--> statement-breakpoint
CREATE INDEX `cash_movements_session_idx` ON `cash_movements` (`cash_session_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `cash_sessions` ADD `expected_cents` integer;--> statement-breakpoint
ALTER TABLE `cash_sessions` ADD `cut_summary` text;--> statement-breakpoint
-- cash_movements solo se agrega. Estos triggers no están en el snapshot de Drizzle: si una migración
-- reconstruye la tabla, hay que volver a crearlos (docs/TRAMPAS.md). Una corrección es un movimiento contrario.
CREATE TRIGGER `cash_movements_no_update` BEFORE UPDATE ON `cash_movements`
BEGIN
	SELECT RAISE(ABORT, 'cash_movements solo se agrega: no se edita');
END;--> statement-breakpoint
CREATE TRIGGER `cash_movements_no_delete` BEFORE DELETE ON `cash_movements`
BEGIN
	SELECT RAISE(ABORT, 'cash_movements solo se agrega: no se borra');
END;

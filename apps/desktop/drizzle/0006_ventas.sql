CREATE TABLE `sale_refund_lines` (
	`id` text PRIMARY KEY NOT NULL,
	`refund_id` text NOT NULL,
	`sale_line_id` text NOT NULL,
	`qty` integer NOT NULL,
	`amount_cents` integer NOT NULL,
	`cost_total_cents` integer,
	FOREIGN KEY (`refund_id`) REFERENCES `sale_refunds`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`sale_line_id`) REFERENCES `sale_lines`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "sale_refund_lines_qty_ck" CHECK("sale_refund_lines"."qty" > 0),
	CONSTRAINT "sale_refund_lines_amount_ck" CHECK("sale_refund_lines"."amount_cents" >= 0)
);
--> statement-breakpoint
CREATE INDEX `sale_refund_lines_refund_idx` ON `sale_refund_lines` (`refund_id`);--> statement-breakpoint
CREATE INDEX `sale_refund_lines_line_idx` ON `sale_refund_lines` (`sale_line_id`);--> statement-breakpoint
CREATE TABLE `sale_refunds` (
	`id` text PRIMARY KEY NOT NULL,
	`sale_id` text NOT NULL,
	`kind` text NOT NULL,
	`cash_session_id` text NOT NULL,
	`operator_id` text NOT NULL,
	`reason` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`cost_total_cents` integer,
	`business_date` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`sale_id`) REFERENCES `sales`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cash_session_id`) REFERENCES `cash_sessions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`operator_id`) REFERENCES `operators`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "sale_refunds_kind_ck" CHECK("sale_refunds"."kind" IN ('cancelacion', 'devolucion')),
	CONSTRAINT "sale_refunds_reason_ck" CHECK(length("sale_refunds"."reason") BETWEEN 1 AND 120),
	CONSTRAINT "sale_refunds_amount_ck" CHECK("sale_refunds"."amount_cents" >= 0)
);
--> statement-breakpoint
CREATE INDEX `sale_refunds_sale_idx` ON `sale_refunds` (`sale_id`);--> statement-breakpoint
CREATE INDEX `sale_refunds_session_idx` ON `sale_refunds` (`cash_session_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `sale_refunds_one_cancel_uq` ON `sale_refunds` (`sale_id`) WHERE "sale_refunds"."kind" = 'cancelacion';--> statement-breakpoint
ALTER TABLE `sales` ADD `cancelled_at` text;--> statement-breakpoint
ALTER TABLE `sales` ADD `cancelled_by` text REFERENCES operators(id);--> statement-breakpoint
ALTER TABLE `sales` ADD `cancel_reason` text;--> statement-breakpoint
-- sale_refunds y sale_refund_lines solo se agregan. Estos triggers no están en el snapshot de Drizzle: si una migración
-- reconstruye alguna de las dos tablas, hay que volver a crearlos (docs/TRAMPAS.md). Un error se corrige con otro reembolso, no con una edición.
CREATE TRIGGER `sale_refunds_no_update` BEFORE UPDATE ON `sale_refunds`
BEGIN
	SELECT RAISE(ABORT, 'sale_refunds solo se agrega: no se edita');
END;--> statement-breakpoint
CREATE TRIGGER `sale_refunds_no_delete` BEFORE DELETE ON `sale_refunds`
BEGIN
	SELECT RAISE(ABORT, 'sale_refunds solo se agrega: no se borra');
END;--> statement-breakpoint
CREATE TRIGGER `sale_refund_lines_no_update` BEFORE UPDATE ON `sale_refund_lines`
BEGIN
	SELECT RAISE(ABORT, 'sale_refund_lines solo se agrega: no se edita');
END;--> statement-breakpoint
CREATE TRIGGER `sale_refund_lines_no_delete` BEFORE DELETE ON `sale_refund_lines`
BEGIN
	SELECT RAISE(ABORT, 'sale_refund_lines solo se agrega: no se borra');
END;

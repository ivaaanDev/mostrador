ALTER TABLE `operators` RENAME COLUMN "pin_hash" TO "password_hash";--> statement-breakpoint
CREATE TABLE `cash_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`business_date` text NOT NULL,
	`opened_at` text NOT NULL,
	`opened_by` text NOT NULL,
	`opening_cents` integer NOT NULL,
	`closed_at` text,
	`closed_by` text,
	`counted_cents` integer,
	FOREIGN KEY (`opened_by`) REFERENCES `operators`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`closed_by`) REFERENCES `operators`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `cash_sessions_closed_idx` ON `cash_sessions` (`closed_at`);--> statement-breakpoint
ALTER TABLE `operators` ADD `must_change_password` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `operators` ADD `failed_attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `operators` ADD `locked_until` text;--> statement-breakpoint
ALTER TABLE `operators` ADD `mobile_access` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- Usuarios que ya existían con PIN: el hash sigue sirviendo como contraseña, pero deben elegir una nueva al entrar.
UPDATE `operators` SET `must_change_password` = 1;

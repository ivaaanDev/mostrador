CREATE TABLE `mobile_user_sync` (
	`operator_id` text PRIMARY KEY NOT NULL,
	`linked_at` text,
	`pending` integer DEFAULT false NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`operator_id`) REFERENCES `operators`(`id`) ON UPDATE no action ON DELETE no action
);

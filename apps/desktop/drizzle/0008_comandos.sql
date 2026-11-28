CREATE TABLE `applied_commands` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`operator_id` text NOT NULL,
	`status` text NOT NULL,
	`result` text NOT NULL,
	`applied_at` text NOT NULL,
	`reported_at` text,
	`report_attempts` integer DEFAULT 0 NOT NULL,
	`report_error` text
);

CREATE TABLE `departments` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `departments_name_key_uq` ON `departments` (`name_key`);--> statement-breakpoint
CREATE TABLE `product_barcodes` (
	`id` text PRIMARY KEY NOT NULL,
	`product_id` text NOT NULL,
	`code` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_barcodes_code_uq` ON `product_barcodes` (`code`);--> statement-breakpoint
CREATE INDEX `product_barcodes_product_idx` ON `product_barcodes` (`product_id`);--> statement-breakpoint
CREATE TABLE `products` (
	`id` text PRIMARY KEY NOT NULL,
	`description` text NOT NULL,
	`search_text` text NOT NULL,
	`department_id` text NOT NULL,
	`unit` text NOT NULL,
	`cost_cents` integer,
	`price_cents` integer NOT NULL,
	`wholesale_price_cents` integer,
	`min_stock` integer DEFAULT 0 NOT NULL,
	`stock_qty` integer DEFAULT 0 NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`department_id`) REFERENCES `departments`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "products_price_ck" CHECK("products"."price_cents" >= 0),
	CONSTRAINT "products_cost_ck" CHECK("products"."cost_cents" IS NULL OR "products"."cost_cents" >= 0),
	CONSTRAINT "products_wholesale_ck" CHECK("products"."wholesale_price_cents" IS NULL OR "products"."wholesale_price_cents" >= 0),
	CONSTRAINT "products_min_stock_ck" CHECK("products"."min_stock" >= 0)
);
--> statement-breakpoint
CREATE INDEX `products_search_text_idx` ON `products` (`search_text`);--> statement-breakpoint
CREATE INDEX `products_department_idx` ON `products` (`department_id`);--> statement-breakpoint
CREATE TABLE `stock_movements` (
	`id` text PRIMARY KEY NOT NULL,
	`product_id` text NOT NULL,
	`type` text NOT NULL,
	`qty` integer NOT NULL,
	`cost_cents` integer,
	`operator_id` text NOT NULL,
	`reason` text,
	`reference` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`operator_id`) REFERENCES `operators`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "stock_movements_qty_ck" CHECK("stock_movements"."qty" <> 0)
);
--> statement-breakpoint
CREATE INDEX `stock_movements_product_idx` ON `stock_movements` (`product_id`,`created_at`);--> statement-breakpoint
-- Siembra: UUID fijos. La migración de Supabase (E1) debe sembrar los mismos. No se manda a la nube desde aquí.
-- «Sin departamento» es el último y su id vive en NO_DEPARTMENT_ID (services/catalog.ts); no se puede desactivar.
INSERT INTO `departments` (`id`, `name`, `name_key`, `active`, `created_at`, `updated_at`) VALUES
	('e73b06d4-34e2-409b-a6a3-e593301c670c', 'Abarrotes', 'abarrotes', 1, '2026-11-12T00:00:00.000Z', '2026-11-12T00:00:00.000Z'),
	('62d29d47-3195-44fb-984f-0e547b00b3e7', 'Botanas y dulces', 'botanas y dulces', 1, '2026-11-12T00:00:00.000Z', '2026-11-12T00:00:00.000Z'),
	('6df9e9d0-eb59-4800-9cb1-cc73df870bee', 'Limpieza e higiene', 'limpieza e higiene', 1, '2026-11-12T00:00:00.000Z', '2026-11-12T00:00:00.000Z'),
	('4edf87c1-566d-4c16-99bb-c98650280730', 'Jugos y refrescos', 'jugos y refrescos', 1, '2026-11-12T00:00:00.000Z', '2026-11-12T00:00:00.000Z'),
	('148185bc-bdcf-455c-86b7-97a5ac9a369b', 'Cremería y lácteos', 'cremeria y lacteos', 1, '2026-11-12T00:00:00.000Z', '2026-11-12T00:00:00.000Z'),
	('0e12a75d-38e1-476d-943b-13ba8965699c', 'Galletas', 'galletas', 1, '2026-11-12T00:00:00.000Z', '2026-11-12T00:00:00.000Z'),
	('f4d4107d-a6d7-4232-9751-8bbd485079ce', 'Otros', 'otros', 1, '2026-11-12T00:00:00.000Z', '2026-11-12T00:00:00.000Z'),
	('5c6765d1-0f00-4b9f-a86b-e44235d6cb5d', 'Desechables', 'desechables', 1, '2026-11-12T00:00:00.000Z', '2026-11-12T00:00:00.000Z'),
	('265590c7-da0b-46c3-a17c-8cd31f3063c6', 'Suavizantes', 'suavizantes', 1, '2026-11-12T00:00:00.000Z', '2026-11-12T00:00:00.000Z'),
	('79eaec9c-0e3e-4b07-b3e3-b9820bdb2a88', 'Sin departamento', 'sin departamento', 1, '2026-11-12T00:00:00.000Z', '2026-11-12T00:00:00.000Z');--> statement-breakpoint
-- stock_movements solo se agrega. Estos triggers no están en el snapshot de Drizzle: si una migración
-- reconstruye la tabla, hay que volver a crearlos (docs/TRAMPAS.md).
CREATE TRIGGER `stock_movements_no_update` BEFORE UPDATE ON `stock_movements`
BEGIN
	SELECT RAISE(ABORT, 'stock_movements solo se agrega: no se edita');
END;--> statement-breakpoint
CREATE TRIGGER `stock_movements_no_delete` BEFORE DELETE ON `stock_movements`
BEGIN
	SELECT RAISE(ABORT, 'stock_movements solo se agrega: no se borra');
END;

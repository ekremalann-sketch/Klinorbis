-- Sonuç ve rapor sürümleri: düzeltme eskisini silmez. Gerekçeler zincir kaydına değil, yalnız ekibin okuduğu olay tablosuna yazılır.
CREATE TABLE `order_revisions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`institution` text DEFAULT 'SIM-KURUM-A' NOT NULL,
	`order_reference` text NOT NULL,
	`revision` integer NOT NULL,
	`report` text,
	`entered_by` text NOT NULL,
	`entered_at` integer NOT NULL,
	`approved_by` text,
	`approved_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `order_revisions_no` ON `order_revisions` (`order_reference`,`revision`);
--> statement-breakpoint
CREATE TABLE `order_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`institution` text DEFAULT 'SIM-KURUM-A' NOT NULL,
	`order_reference` text NOT NULL,
	`revision` integer,
	`step` text NOT NULL,
	`reason` text NOT NULL,
	`actor` text NOT NULL,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `order_events_order` ON `order_events` (`order_reference`);
--> statement-breakpoint
ALTER TABLE `visit_charges` ADD `priced` integer DEFAULT 1 NOT NULL;

-- Hasta dosyası: istem, sonuç, hekim kaydı, hizmet kataloğu ve vezne. Adımlar var olan süreç zincirinde (process_chains) yürür.
-- Hasta yalnız kurgusal kodla (HST-SIM-001) temsil edilir; ad, kimlik numarası ve iletişim alanı yoktur.
ALTER TABLE `patient_visits` ADD `institution` text DEFAULT 'SIM-KURUM-A' NOT NULL;
--> statement-breakpoint
ALTER TABLE `patient_visits` ADD `called_at` integer;
--> statement-breakpoint
ALTER TABLE `patient_visits` ADD `called_room` text;
--> statement-breakpoint
CREATE INDEX `patient_visits_opened` ON `patient_visits` (`opened_at`);
--> statement-breakpoint
CREATE TABLE `service_catalog` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`institution` text DEFAULT 'SIM-KURUM-A' NOT NULL,
	`code` text NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`unit_code` text,
	`specimen` text,
	`parameters` text DEFAULT '[]' NOT NULL,
	`target_minutes` integer,
	`price_minor` integer,
	`active` integer DEFAULT 1 NOT NULL,
	`updated_by` text NOT NULL,
	`updated_at` integer NOT NULL,
	`version` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `service_catalog_code` ON `service_catalog` (`institution`,`code`);
--> statement-breakpoint
CREATE TABLE `visit_orders` (
	`reference` text PRIMARY KEY NOT NULL,
	`institution` text DEFAULT 'SIM-KURUM-A' NOT NULL,
	`visit_reference` text NOT NULL,
	`chain_reference` text NOT NULL,
	`kind` text NOT NULL,
	`service_code` text NOT NULL,
	`service_name` text NOT NULL,
	`unit_code` text NOT NULL,
	`requested_unit` text NOT NULL,
	`priority` text NOT NULL,
	`note` text,
	`status` text DEFAULT 'istendi' NOT NULL,
	`barcode` text,
	`scheduled_at` integer,
	`collected_at` integer,
	`collected_by` text,
	`received_at` integer,
	`received_by` text,
	`performed_at` integer,
	`performed_by` text,
	`resulted_at` integer,
	`resulted_by` text,
	`approved_at` integer,
	`approved_by` text,
	`closed_at` integer,
	`due_at` integer,
	`report` text,
	`reason` text,
	`seen_at` integer,
	`seen_by` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`version` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `visit_orders_barcode` ON `visit_orders` (`barcode`) WHERE barcode IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `visit_orders_visit` ON `visit_orders` (`visit_reference`);
--> statement-breakpoint
CREATE INDEX `visit_orders_unit` ON `visit_orders` (`unit_code`,`status`);
--> statement-breakpoint
CREATE INDEX `visit_orders_created` ON `visit_orders` (`created_at`);
--> statement-breakpoint
CREATE TABLE `order_results` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`institution` text DEFAULT 'SIM-KURUM-A' NOT NULL,
	`order_reference` text NOT NULL,
	`revision` integer NOT NULL,
	`position` integer NOT NULL,
	`parameter` text NOT NULL,
	`value` text NOT NULL,
	`unit_label` text,
	`ref_low` real,
	`ref_high` real,
	`entered_by` text NOT NULL,
	`entered_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `order_results_row` ON `order_results` (`order_reference`,`revision`,`position`);
--> statement-breakpoint
CREATE TABLE `visit_records` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`institution` text DEFAULT 'SIM-KURUM-A' NOT NULL,
	`visit_reference` text NOT NULL,
	`kind` text NOT NULL,
	`body` text NOT NULL,
	`replaces_id` integer,
	`author` text NOT NULL,
	`unit_code` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `visit_records_visit` ON `visit_records` (`visit_reference`,`kind`);
--> statement-breakpoint
CREATE UNIQUE INDEX `visit_records_replaces` ON `visit_records` (`replaces_id`) WHERE replaces_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE `visit_charges` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`institution` text DEFAULT 'SIM-KURUM-A' NOT NULL,
	`visit_reference` text NOT NULL,
	`service_code` text NOT NULL,
	`service_name` text NOT NULL,
	`order_reference` text,
	`qty` integer NOT NULL CHECK (`qty` > 0),
	`price_minor` integer NOT NULL CHECK (`price_minor` >= 0),
	`status` text DEFAULT 'gecerli' NOT NULL,
	`reason` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `visit_charges_visit` ON `visit_charges` (`visit_reference`);
--> statement-breakpoint
CREATE UNIQUE INDEX `visit_charges_order` ON `visit_charges` (`order_reference`) WHERE order_reference IS NOT NULL;
--> statement-breakpoint
CREATE TABLE `visit_payments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`institution` text DEFAULT 'SIM-KURUM-A' NOT NULL,
	`visit_reference` text NOT NULL,
	`receipt_no` text NOT NULL,
	`amount_minor` integer NOT NULL CHECK (`amount_minor` > 0),
	`method` text NOT NULL,
	`status` text DEFAULT 'gecerli' NOT NULL,
	`reason` text,
	`cancelled_by` text,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `visit_payments_receipt` ON `visit_payments` (`receipt_no`);
--> statement-breakpoint
CREATE INDEX `visit_payments_visit` ON `visit_payments` (`visit_reference`);

-- Hasta akışı ve depo: adımlar var olan süreç zinciri motorunda (process_chains) yürür; burada yalnız ziyaret, kurum ayarı ve stok tutulur.
-- Kimlik, tanı, belirti veya klinik içerik alanı yoktur; hasta yalnız kurgusal kodla (HST-SIM-001) temsil edilir.
ALTER TABLE `process_chains` ADD `visit_reference` text;
--> statement-breakpoint
ALTER TABLE `process_chains` ADD `step_kind` text;
--> statement-breakpoint
ALTER TABLE `process_chains` ADD `priority` text;
--> statement-breakpoint
CREATE INDEX `process_chains_visit` ON `process_chains` (`visit_reference`);
--> statement-breakpoint
CREATE TABLE `patient_visits` (
	`reference` text PRIMARY KEY NOT NULL,
	`patient_code` text NOT NULL,
	`entry` text NOT NULL,
	`appointment_ref` text,
	`branch_unit` text NOT NULL,
	`care_unit` text NOT NULL,
	`bed_id` text,
	`queue_day` text NOT NULL,
	`queue_no` integer NOT NULL,
	`provision` text DEFAULT 'bekliyor' NOT NULL,
	`status` text DEFAULT 'acik' NOT NULL,
	`discharge_decided_at` integer,
	`discharge_decided_by` text,
	`outcome` text,
	`opened_by` text NOT NULL,
	`opened_at` integer NOT NULL,
	`closed_at` integer,
	`updated_at` integer NOT NULL,
	`version` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `patient_visits_one_open` ON `patient_visits` (`patient_code`) WHERE status = 'acik';
--> statement-breakpoint
CREATE UNIQUE INDEX `patient_visits_queue` ON `patient_visits` (`branch_unit`,`queue_day`,`queue_no`);
--> statement-breakpoint
CREATE INDEX `patient_visits_care` ON `patient_visits` (`care_unit`,`status`);
--> statement-breakpoint
CREATE TABLE `flow_settings` (
	`step_kind` text PRIMARY KEY NOT NULL,
	`unit_code` text,
	`target_minutes` integer,
	`updated_by` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `stock_items` (
	`code` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`unit_label` text NOT NULL,
	`store_unit` text NOT NULL,
	`min_qty` integer,
	`max_qty` integer,
	`active` integer DEFAULT 1 NOT NULL,
	`created_by` text NOT NULL,
	`updated_at` integer NOT NULL,
	`version` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `stock_lots` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`item_code` text NOT NULL,
	`lot` text NOT NULL,
	`expires_on` text,
	`qty` integer NOT NULL CHECK (`qty` >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stock_lots_item_lot` ON `stock_lots` (`item_code`,`lot`);
--> statement-breakpoint
CREATE TABLE `stock_movements` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`item_code` text NOT NULL,
	`lot` text NOT NULL,
	`kind` text NOT NULL,
	`qty` integer NOT NULL,
	`reference` text,
	`actor` text NOT NULL,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `stock_movements_item` ON `stock_movements` (`item_code`,`at`);
--> statement-breakpoint
CREATE INDEX `stock_movements_ref` ON `stock_movements` (`reference`);
--> statement-breakpoint
CREATE TABLE `stock_requests` (
	`chain_reference` text PRIMARY KEY NOT NULL,
	`item_code` text NOT NULL,
	`qty` integer NOT NULL,
	`requester_unit` text NOT NULL,
	`approved_by` text,
	`issued_by` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `stock_requests_item` ON `stock_requests` (`item_code`);

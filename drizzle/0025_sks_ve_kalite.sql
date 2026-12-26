-- SKS periyodik kontroller, tıbbi atık (48 saat / ≤4°C 168 saat), kalite doküman onayları ve olay/şikâyet/HAP/malzeme takibi.
CREATE TABLE `sks_periodic_checks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`reference` text NOT NULL,
	`category` text NOT NULL,
	`title` text NOT NULL,
	`unit_code` text NOT NULL,
	`period` text NOT NULL,
	`target_value` text NOT NULL,
	`measured_value` text NOT NULL,
	`status` text NOT NULL,
	`checked_by` text NOT NULL,
	`due_at` integer,
	`verified_by` text,
	`verified_at` integer,
	`decision_reason` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sks_periodic_checks_ref` ON `sks_periodic_checks` (`reference`);
--> statement-breakpoint
CREATE INDEX `sks_periodic_checks_unit` ON `sks_periodic_checks` (`unit_code`,`status`);
--> statement-breakpoint
CREATE TABLE `medical_waste_logs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`reference` text NOT NULL,
	`unit_code` text NOT NULL,
	`bag_tag` text NOT NULL,
	`weight_kg` text NOT NULL,
	`storage_temp_c` text NOT NULL,
	`stored_at` integer NOT NULL,
	`max_hours` integer NOT NULL,
	`carrier_manifest` text,
	`status` text DEFAULT 'depoda' NOT NULL,
	`recorded_by` text NOT NULL,
	`handed_over_by` text,
	`handed_over_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `medical_waste_logs_ref` ON `medical_waste_logs` (`reference`);
--> statement-breakpoint
CREATE INDEX `medical_waste_logs_unit_status` ON `medical_waste_logs` (`unit_code`,`status`);
--> statement-breakpoint
CREATE TABLE `quality_documents` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`doc_code` text NOT NULL,
	`title` text NOT NULL,
	`unit_code` text NOT NULL,
	`version` text DEFAULT '1.0' NOT NULL,
	`status` text DEFAULT 'taslak' NOT NULL,
	`author_email` text NOT NULL,
	`approved_by` text,
	`decision_reason` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quality_documents_code` ON `quality_documents` (`doc_code`);
--> statement-breakpoint
CREATE INDEX `quality_documents_unit_status` ON `quality_documents` (`unit_code`,`status`);
--> statement-breakpoint
CREATE TABLE `quality_incidents` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`reference` text NOT NULL,
	`kind` text NOT NULL,
	`unit_code` text NOT NULL,
	`summary` text NOT NULL,
	`status` text DEFAULT 'acik' NOT NULL,
	`reporter_email` text NOT NULL,
	`owner_unit` text NOT NULL,
	`assigned_to` text,
	`decision_reason` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `quality_incidents_ref` ON `quality_incidents` (`reference`);
--> statement-breakpoint
CREATE INDEX `quality_incidents_unit_status` ON `quality_incidents` (`owner_unit`,`status`);

-- Kurumsal çağrı, talep ve birim akış izleme zinciri (bağlantı noktası → alan kişi → veren kişi → kabul eden → onay/aktarım → kapanış).
-- Hasta ile ilişkilendirilebilen ham kimlik bilgisi tutulmaz; yalnızca maskeli referanslar kaydedilir.
CREATE TABLE `process_chains` (
	`reference` text PRIMARY KEY NOT NULL,
	`source_channel` text NOT NULL,
	`caller_ref` text NOT NULL,
	`request_type_code` text NOT NULL,
	`title` text NOT NULL,
	`location` text,
	`intake_actor` text NOT NULL,
	`current_unit_code` text NOT NULL,
	`current_owner` text,
	`status` text DEFAULT 'acik' NOT NULL,
	`sla_due_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`closed_at` integer
);
--> statement-breakpoint
CREATE INDEX `process_chains_unit_status` ON `process_chains` (`current_unit_code`,`status`);
--> statement-breakpoint
CREATE INDEX `process_chains_intake_actor` ON `process_chains` (`intake_actor`,`status`);
--> statement-breakpoint
CREATE INDEX `process_chains_created` ON `process_chains` (`created_at`);
--> statement-breakpoint
CREATE TABLE `process_chain_hops` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`chain_reference` text NOT NULL,
	`hop_index` integer NOT NULL,
	`action` text NOT NULL,
	`from_unit_code` text,
	`to_unit_code` text,
	`given_by` text,
	`received_by` text,
	`decision` text,
	`reason` text,
	`duration_sec` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `process_chain_hops_chain_idx` ON `process_chain_hops` (`chain_reference`,`hop_index`);
--> statement-breakpoint
CREATE INDEX `process_chain_hops_chain_time` ON `process_chain_hops` (`chain_reference`,`created_at`);

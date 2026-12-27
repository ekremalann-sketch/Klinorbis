-- Kurum ayrımı: ortak kayıt tablolarına kurum sütunu. Var olan bütün kayıtlar ana kuruma (SIM-KURUM-A) aittir.
ALTER TABLE `process_chains` ADD `institution` text DEFAULT 'SIM-KURUM-A' NOT NULL;
--> statement-breakpoint
ALTER TABLE `sks_periodic_checks` ADD `institution` text DEFAULT 'SIM-KURUM-A' NOT NULL;
--> statement-breakpoint
ALTER TABLE `medical_waste_logs` ADD `institution` text DEFAULT 'SIM-KURUM-A' NOT NULL;
--> statement-breakpoint
ALTER TABLE `quality_documents` ADD `institution` text DEFAULT 'SIM-KURUM-A' NOT NULL;
--> statement-breakpoint
ALTER TABLE `quality_incidents` ADD `institution` text DEFAULT 'SIM-KURUM-A' NOT NULL;
--> statement-breakpoint
ALTER TABLE `operational_tasks` ADD `institution` text DEFAULT 'SIM-KURUM-A' NOT NULL;
--> statement-breakpoint
ALTER TABLE `service_requests` ADD `institution` text DEFAULT 'SIM-KURUM-A' NOT NULL;
--> statement-breakpoint
ALTER TABLE `shift_handoffs` ADD `institution` text DEFAULT 'SIM-KURUM-A' NOT NULL;
--> statement-breakpoint
CREATE INDEX `process_chains_institution` ON `process_chains` (`institution`,`status`,`current_unit_code`);
--> statement-breakpoint
CREATE INDEX `operational_tasks_institution` ON `operational_tasks` (`institution`,`unit_code`,`status`);

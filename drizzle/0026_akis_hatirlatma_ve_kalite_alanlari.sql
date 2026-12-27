-- Süre hatırlatmaları: aynı eşik için bildirimin bir kez üretildiğini kaydeder (zincir hedef süresi, yatış sayaçları, atık depo süresi, kontrol ve bakım vadesi).
CREATE TABLE `ops_reminders` (
	`key` text PRIMARY KEY NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
-- Tıbbi atık: uzatılmış süre yalnız geçici depoda, ≤4 °C ve depo kapasitesi uygunken geçerlidir.
ALTER TABLE `medical_waste_logs` ADD `storage_place` text;
--> statement-breakpoint
ALTER TABLE `medical_waste_logs` ADD `capacity_ok` integer;
--> statement-breakpoint
ALTER TABLE `medical_waste_logs` ADD `temp_checked_at` integer;
--> statement-breakpoint
-- Düzeltici/önleyici faaliyet: kaynak kayıt, kök neden, yapılan faaliyet, termin ve faaliyeti yapan kişi.
ALTER TABLE `quality_incidents` ADD `source_ref` text;
--> statement-breakpoint
ALTER TABLE `quality_incidents` ADD `root_cause` text;
--> statement-breakpoint
ALTER TABLE `quality_incidents` ADD `corrective_action` text;
--> statement-breakpoint
ALTER TABLE `quality_incidents` ADD `action_due_at` integer;
--> statement-breakpoint
ALTER TABLE `quality_incidents` ADD `action_by` text;
--> statement-breakpoint
-- Renkli kod ekipleri kurum prosedürüne göre değişir; satır yoksa üründeki varsayılan ekip geçerlidir.
CREATE TABLE `color_code_teams` (
	`color` text NOT NULL,
	`unit_code` text NOT NULL,
	`updated_by` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`color`, `unit_code`)
);

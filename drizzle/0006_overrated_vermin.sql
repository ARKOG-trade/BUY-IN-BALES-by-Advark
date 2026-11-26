ALTER TABLE `marketplace_listings` ADD `baleOrigin` varchar(120);--> statement-breakpoint
ALTER TABLE `marketplace_listings` ADD `weightKg` decimal(10,2);--> statement-breakpoint
ALTER TABLE `marketplace_order_lines` ADD `baleOriginSnapshot` varchar(120);--> statement-breakpoint
ALTER TABLE `marketplace_order_lines` ADD `weightKgSnapshot` decimal(10,2);
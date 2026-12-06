CREATE TABLE `marketplace_listing_images` (
	`id` int AUTO_INCREMENT NOT NULL,
	`listingId` int NOT NULL,
	`storageKey` varchar(500) NOT NULL,
	`displayOrder` int NOT NULL DEFAULT 0,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `marketplace_listing_images_id` PRIMARY KEY(`id`),
	CONSTRAINT `marketplace_listing_images_order_uidx` UNIQUE(`listingId`,`displayOrder`),
	CONSTRAINT `marketplace_listing_images_storage_key_uidx` UNIQUE(`storageKey`)
);
--> statement-breakpoint
ALTER TABLE `marketplace_listing_images` ADD CONSTRAINT `marketplace_listing_images_listingId_marketplace_listings_id_fk` FOREIGN KEY (`listingId`) REFERENCES `marketplace_listings`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `marketplace_listing_images_listing_idx` ON `marketplace_listing_images` (`listingId`);
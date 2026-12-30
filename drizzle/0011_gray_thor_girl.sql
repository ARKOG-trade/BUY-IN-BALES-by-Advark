CREATE TABLE `customer_retailer_partnerships` (
	`id` int AUTO_INCREMENT NOT NULL,
	`allocationId` int NOT NULL,
	`customerName` varchar(255) NOT NULL,
	`customerEmail` varchar(320) NOT NULL,
	`retailerId` int NOT NULL,
	`principalAmount` decimal(12,2) NOT NULL,
	`profitAmount` decimal(12,2) NOT NULL,
	`totalPayoutAmount` decimal(12,2) NOT NULL,
	`amountRepaid` decimal(12,2) NOT NULL DEFAULT '0.00',
	`fundedAt` timestamp NOT NULL,
	`dueAt` timestamp NOT NULL,
	`status` enum('active','partially_repaid','repaid') NOT NULL DEFAULT 'active',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `customer_retailer_partnerships_id` PRIMARY KEY(`id`),
	CONSTRAINT `customer_retailer_partnerships_allocation_uidx` UNIQUE(`allocationId`)
);
--> statement-breakpoint
CREATE TABLE `customer_retailer_repayments` (
	`id` int AUTO_INCREMENT NOT NULL,
	`partnershipId` int NOT NULL,
	`amount` decimal(12,2) NOT NULL,
	`paymentReference` varchar(255),
	`evidenceUrl` text,
	`status` enum('pending','verified','rejected') NOT NULL DEFAULT 'pending',
	`reviewedByAdminId` int,
	`reviewedAt` timestamp,
	`rejectionReason` text,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `customer_retailer_repayments_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `retailer_listing_offers` (
	`id` int AUTO_INCREMENT NOT NULL,
	`listingId` int NOT NULL,
	`retailerId` int NOT NULL,
	`requestedQuantity` int NOT NULL,
	`approvedQuantity` int NOT NULL DEFAULT 0,
	`status` enum('pending','approved','rejected') NOT NULL DEFAULT 'pending',
	`reviewedByAdminId` int,
	`reviewedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `retailer_listing_offers_id` PRIMARY KEY(`id`),
	CONSTRAINT `retailer_listing_offers_listing_retailer_uidx` UNIQUE(`listingId`,`retailerId`)
);
--> statement-breakpoint
CREATE TABLE `retailer_order_allocations` (
	`id` int AUTO_INCREMENT NOT NULL,
	`orderId` int NOT NULL,
	`retailerId` int NOT NULL,
	`quantity` int NOT NULL,
	`principalAmount` decimal(12,2) NOT NULL,
	`status` enum('pending','accepted','completed','cancelled') NOT NULL DEFAULT 'pending',
	`acceptedAt` timestamp,
	`completedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `retailer_order_allocations_id` PRIMARY KEY(`id`),
	CONSTRAINT `retailer_order_allocations_order_retailer_uidx` UNIQUE(`orderId`,`retailerId`)
);
--> statement-breakpoint
ALTER TABLE `marketplace_order_lines` ADD `retailerId` int;--> statement-breakpoint
ALTER TABLE `customer_retailer_partnerships` ADD CONSTRAINT `crp_alloc_fk` FOREIGN KEY (`allocationId`) REFERENCES `retailer_order_allocations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_retailer_partnerships` ADD CONSTRAINT `customer_retailer_partnerships_retailerId_portal_accounts_id_fk` FOREIGN KEY (`retailerId`) REFERENCES `portal_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_retailer_repayments` ADD CONSTRAINT `crr_part_fk` FOREIGN KEY (`partnershipId`) REFERENCES `customer_retailer_partnerships`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_retailer_repayments` ADD CONSTRAINT `crr_admin_fk` FOREIGN KEY (`reviewedByAdminId`) REFERENCES `admin_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retailer_listing_offers` ADD CONSTRAINT `retailer_listing_offers_listingId_marketplace_listings_id_fk` FOREIGN KEY (`listingId`) REFERENCES `marketplace_listings`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retailer_listing_offers` ADD CONSTRAINT `retailer_listing_offers_retailerId_portal_accounts_id_fk` FOREIGN KEY (`retailerId`) REFERENCES `portal_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retailer_listing_offers` ADD CONSTRAINT `retailer_listing_offers_reviewedByAdminId_admin_accounts_id_fk` FOREIGN KEY (`reviewedByAdminId`) REFERENCES `admin_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retailer_order_allocations` ADD CONSTRAINT `retailer_order_allocations_orderId_marketplace_orders_id_fk` FOREIGN KEY (`orderId`) REFERENCES `marketplace_orders`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `retailer_order_allocations` ADD CONSTRAINT `retailer_order_allocations_retailerId_portal_accounts_id_fk` FOREIGN KEY (`retailerId`) REFERENCES `portal_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `customer_retailer_partnerships_retailer_status_idx` ON `customer_retailer_partnerships` (`retailerId`,`status`);--> statement-breakpoint
CREATE INDEX `customer_retailer_partnerships_due_idx` ON `customer_retailer_partnerships` (`dueAt`);--> statement-breakpoint
CREATE INDEX `customer_retailer_repayments_partnership_idx` ON `customer_retailer_repayments` (`partnershipId`);--> statement-breakpoint
CREATE INDEX `customer_retailer_repayments_status_idx` ON `customer_retailer_repayments` (`status`);--> statement-breakpoint
CREATE INDEX `retailer_listing_offers_retailer_idx` ON `retailer_listing_offers` (`retailerId`);--> statement-breakpoint
CREATE INDEX `retailer_listing_offers_status_idx` ON `retailer_listing_offers` (`status`);--> statement-breakpoint
CREATE INDEX `retailer_order_allocations_retailer_status_idx` ON `retailer_order_allocations` (`retailerId`,`status`);--> statement-breakpoint
ALTER TABLE `marketplace_order_lines` ADD CONSTRAINT `marketplace_order_lines_retailerId_portal_accounts_id_fk` FOREIGN KEY (`retailerId`) REFERENCES `portal_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `marketplace_order_lines_retailer_idx` ON `marketplace_order_lines` (`retailerId`);
--> statement-breakpoint
ALTER TABLE `marketplace_orders`
MODIFY COLUMN `orderMode`
ENUM('direct','retailer_partner','customer_funded') NOT NULL;
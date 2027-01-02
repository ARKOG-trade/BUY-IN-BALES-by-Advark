CREATE TABLE `bank_transfer_payments` (
	`id` int AUTO_INCREMENT NOT NULL,
	`orderId` int NOT NULL,
	`transferReference` varchar(100) NOT NULL,
	`expectedAmount` bigint unsigned NOT NULL,
	`currency` enum('NGN') NOT NULL DEFAULT 'NGN',
	`status` enum('pending','customer_notified','verified','rejected','expired') NOT NULL DEFAULT 'pending',
	`reservationExpiresAt` timestamp NOT NULL,
	`customerAccessTokenHash` varchar(64) NOT NULL,
	`customerNotifiedAt` timestamp,
	`receiptStorageKey` varchar(500),
	`receiptFileName` varchar(255),
	`verifiedAt` timestamp,
	`verifiedByAdminId` int,
	`rejectedAt` timestamp,
	`rejectedByAdminId` int,
	`rejectionReason` varchar(500),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `bank_transfer_payments_id` PRIMARY KEY(`id`),
	CONSTRAINT `bank_transfer_payments_transfer_reference_uidx` UNIQUE(`transferReference`),
	CONSTRAINT `bank_transfer_payments_customer_token_hash_uidx` UNIQUE(`customerAccessTokenHash`),
	CONSTRAINT `bank_transfer_payments_order_uidx` UNIQUE(`orderId`)
);
--> statement-breakpoint
ALTER TABLE `marketplace_orders` ADD `paymentProvider` enum('bank_transfer','paystack','manual');--> statement-breakpoint
ALTER TABLE `bank_transfer_payments` ADD CONSTRAINT `bank_transfer_payments_orderId_marketplace_orders_id_fk` FOREIGN KEY (`orderId`) REFERENCES `marketplace_orders`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_transfer_payments` ADD CONSTRAINT `bank_transfer_payments_verifiedByAdminId_admin_accounts_id_fk` FOREIGN KEY (`verifiedByAdminId`) REFERENCES `admin_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bank_transfer_payments` ADD CONSTRAINT `bank_transfer_payments_rejectedByAdminId_admin_accounts_id_fk` FOREIGN KEY (`rejectedByAdminId`) REFERENCES `admin_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `bank_transfer_payments_status_idx` ON `bank_transfer_payments` (`status`);--> statement-breakpoint
CREATE INDEX `bank_transfer_payments_created_at_idx` ON `bank_transfer_payments` (`createdAt`);--> statement-breakpoint
CREATE INDEX `marketplace_orders_payment_provider_idx` ON `marketplace_orders` (`paymentProvider`);
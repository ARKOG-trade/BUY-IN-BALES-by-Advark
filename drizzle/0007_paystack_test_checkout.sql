CREATE TABLE `paystack_payments` (
	`id` int AUTO_INCREMENT NOT NULL,
	`orderId` int NOT NULL,
	`reference` varchar(100) NOT NULL,
	`amount` bigint unsigned NOT NULL,
	`currency` enum('NGN') NOT NULL DEFAULT 'NGN',
	`status` enum('initialized','successful','failed','expired','refund_required','reconciliation_required') NOT NULL DEFAULT 'initialized',
	`transactionId` varchar(64),
	`observedTransactionId` varchar(64),
	`authorizationUrl` varchar(2048),
	`accessCode` varchar(100),
	`paidAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `paystack_payments_id` PRIMARY KEY(`id`),
	CONSTRAINT `paystack_payments_reference_uidx` UNIQUE(`reference`),
	CONSTRAINT `paystack_payments_transaction_id_uidx` UNIQUE(`transactionId`)
);
--> statement-breakpoint
ALTER TABLE `reserve_allocations` MODIFY COLUMN `status` enum('active','refund_committed','released','consumed','payment_pending') NOT NULL DEFAULT 'active';--> statement-breakpoint
ALTER TABLE `marketplace_orders` ADD `paymentExpiresAt` timestamp;--> statement-breakpoint
ALTER TABLE `marketplace_orders` ADD `stockReservedAt` timestamp;--> statement-breakpoint
ALTER TABLE `paystack_payments` ADD CONSTRAINT `paystack_payments_orderId_marketplace_orders_id_fk` FOREIGN KEY (`orderId`) REFERENCES `marketplace_orders`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `paystack_payments_order_idx` ON `paystack_payments` (`orderId`);--> statement-breakpoint
CREATE INDEX `paystack_payments_status_idx` ON `paystack_payments` (`status`);
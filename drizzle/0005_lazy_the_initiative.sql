CREATE TABLE `admin_accounts` (
	`id` int AUTO_INCREMENT NOT NULL,
	`email` varchar(320) NOT NULL,
	`passwordHash` varchar(255) NOT NULL,
	`fullName` varchar(120) NOT NULL,
	`adminRole` enum('admin','super_admin') NOT NULL DEFAULT 'admin',
	`isActive` int NOT NULL DEFAULT 1,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `admin_accounts_id` PRIMARY KEY(`id`),
	CONSTRAINT `admin_accounts_email_unique` UNIQUE(`email`)
);
--> statement-breakpoint
CREATE TABLE `admin_sessions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`accountId` int NOT NULL,
	`tokenHash` varchar(64) NOT NULL,
	`expiresAt` timestamp NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `admin_sessions_id` PRIMARY KEY(`id`),
	CONSTRAINT `admin_sessions_tokenHash_unique` UNIQUE(`tokenHash`)
);
--> statement-breakpoint
CREATE TABLE `buyer_refunds` (
	`id` int AUTO_INCREMENT NOT NULL,
	`reserveAccountId` int NOT NULL,
	`orderId` int NOT NULL,
	`allocationId` int,
	`amount` decimal(24,8) NOT NULL,
	`currency` varchar(3) NOT NULL,
	`status` enum('due','recorded','verified') NOT NULL DEFAULT 'due',
	`dueAt` timestamp NOT NULL,
	`recordedByAdminId` int,
	`verifiedByAdminId` int,
	`paymentReference` varchar(160),
	`recordedAt` timestamp,
	`verifiedAt` timestamp,
	`reviewerNote` varchar(500),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `buyer_refunds_id` PRIMARY KEY(`id`),
	CONSTRAINT `buyer_refunds_orderId_unique` UNIQUE(`orderId`)
);
--> statement-breakpoint
CREATE TABLE `reserve_accounts` (
	`id` int AUTO_INCREMENT NOT NULL,
	`currency` varchar(3) NOT NULL,
	`verifiedCashBalance` decimal(24,8) NOT NULL DEFAULT '0',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `reserve_accounts_id` PRIMARY KEY(`id`),
	CONSTRAINT `reserve_accounts_currency_unique` UNIQUE(`currency`)
);
--> statement-breakpoint
CREATE TABLE `reserve_allocations` (
	`id` int AUTO_INCREMENT NOT NULL,
	`reserveAccountId` int NOT NULL,
	`orderId` int NOT NULL,
	`amount` decimal(24,8) NOT NULL,
	`currency` varchar(3) NOT NULL,
	`status` enum('active','refund_committed','released','consumed') NOT NULL DEFAULT 'active',
	`allocatedAt` timestamp NOT NULL DEFAULT (now()),
	`releasedAt` timestamp,
	`consumedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `reserve_allocations_id` PRIMARY KEY(`id`),
	CONSTRAINT `reserve_allocations_orderId_unique` UNIQUE(`orderId`)
);
--> statement-breakpoint
CREATE TABLE `reserve_deposits` (
	`id` int AUTO_INCREMENT NOT NULL,
	`reserveAccountId` int NOT NULL,
	`amount` decimal(24,8) NOT NULL,
	`currency` varchar(3) NOT NULL,
	`paymentReference` varchar(160) NOT NULL,
	`depositDate` timestamp NOT NULL,
	`status` enum('pending','verified','rejected') NOT NULL DEFAULT 'pending',
	`recordedByAdminId` int NOT NULL,
	`verifiedByAdminId` int,
	`recordedAt` timestamp NOT NULL DEFAULT (now()),
	`verifiedAt` timestamp,
	`reviewerNote` varchar(500),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `reserve_deposits_id` PRIMARY KEY(`id`),
	CONSTRAINT `reserve_deposits_currency_payment_reference_uidx` UNIQUE(`currency`,`paymentReference`)
);
--> statement-breakpoint
CREATE TABLE `reserve_transactions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`reserveAccountId` int NOT NULL,
	`currency` varchar(3) NOT NULL,
	`amount` decimal(24,8) NOT NULL,
	`transactionType` enum('deposit','allocation','allocation_release','buyer_refund','retailer_recovery','adjustment') NOT NULL,
	`direction` enum('credit','debit','memo') NOT NULL,
	`eventKey` varchar(120) NOT NULL,
	`referenceType` varchar(40) NOT NULL,
	`referenceId` int NOT NULL,
	`description` varchar(500),
	`performedByAdminId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `reserve_transactions_id` PRIMARY KEY(`id`),
	CONSTRAINT `reserve_transactions_event_key_uidx` UNIQUE(`eventKey`)
);
--> statement-breakpoint
ALTER TABLE `buyer_remittances` ADD `reviewedByAdminId` int;--> statement-breakpoint
ALTER TABLE `buyer_remittances` ADD `reviewedAt` timestamp;--> statement-breakpoint
ALTER TABLE `marketplace_orders` ADD `fundedAt` timestamp;--> statement-breakpoint
ALTER TABLE `marketplace_orders` ADD `repaymentDueAt` timestamp;--> statement-breakpoint
ALTER TABLE `admin_sessions` ADD CONSTRAINT `admin_sessions_accountId_admin_accounts_id_fk` FOREIGN KEY (`accountId`) REFERENCES `admin_accounts`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `buyer_refunds` ADD CONSTRAINT `buyer_refunds_reserveAccountId_reserve_accounts_id_fk` FOREIGN KEY (`reserveAccountId`) REFERENCES `reserve_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `buyer_refunds` ADD CONSTRAINT `buyer_refunds_orderId_marketplace_orders_id_fk` FOREIGN KEY (`orderId`) REFERENCES `marketplace_orders`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `buyer_refunds` ADD CONSTRAINT `buyer_refunds_allocationId_reserve_allocations_id_fk` FOREIGN KEY (`allocationId`) REFERENCES `reserve_allocations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `buyer_refunds` ADD CONSTRAINT `buyer_refunds_recordedByAdminId_admin_accounts_id_fk` FOREIGN KEY (`recordedByAdminId`) REFERENCES `admin_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `buyer_refunds` ADD CONSTRAINT `buyer_refunds_verifiedByAdminId_admin_accounts_id_fk` FOREIGN KEY (`verifiedByAdminId`) REFERENCES `admin_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reserve_allocations` ADD CONSTRAINT `reserve_allocations_reserveAccountId_reserve_accounts_id_fk` FOREIGN KEY (`reserveAccountId`) REFERENCES `reserve_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reserve_allocations` ADD CONSTRAINT `reserve_allocations_orderId_marketplace_orders_id_fk` FOREIGN KEY (`orderId`) REFERENCES `marketplace_orders`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reserve_deposits` ADD CONSTRAINT `reserve_deposits_reserveAccountId_reserve_accounts_id_fk` FOREIGN KEY (`reserveAccountId`) REFERENCES `reserve_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reserve_deposits` ADD CONSTRAINT `reserve_deposits_recordedByAdminId_admin_accounts_id_fk` FOREIGN KEY (`recordedByAdminId`) REFERENCES `admin_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reserve_deposits` ADD CONSTRAINT `reserve_deposits_verifiedByAdminId_admin_accounts_id_fk` FOREIGN KEY (`verifiedByAdminId`) REFERENCES `admin_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reserve_transactions` ADD CONSTRAINT `reserve_transactions_reserveAccountId_reserve_accounts_id_fk` FOREIGN KEY (`reserveAccountId`) REFERENCES `reserve_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `reserve_transactions` ADD CONSTRAINT `reserve_transactions_performedByAdminId_admin_accounts_id_fk` FOREIGN KEY (`performedByAdminId`) REFERENCES `admin_accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `buyer_refunds_account_idx` ON `buyer_refunds` (`reserveAccountId`);--> statement-breakpoint
CREATE INDEX `buyer_refunds_allocation_idx` ON `buyer_refunds` (`allocationId`);--> statement-breakpoint
CREATE INDEX `buyer_refunds_currency_idx` ON `buyer_refunds` (`currency`);--> statement-breakpoint
CREATE INDEX `buyer_refunds_status_idx` ON `buyer_refunds` (`status`);--> statement-breakpoint
CREATE INDEX `buyer_refunds_created_at_idx` ON `buyer_refunds` (`createdAt`);--> statement-breakpoint
CREATE INDEX `buyer_refunds_status_due_at_idx` ON `buyer_refunds` (`status`,`dueAt`);--> statement-breakpoint
CREATE INDEX `reserve_accounts_created_at_idx` ON `reserve_accounts` (`createdAt`);--> statement-breakpoint
CREATE INDEX `reserve_allocations_account_idx` ON `reserve_allocations` (`reserveAccountId`);--> statement-breakpoint
CREATE INDEX `reserve_allocations_currency_idx` ON `reserve_allocations` (`currency`);--> statement-breakpoint
CREATE INDEX `reserve_allocations_status_idx` ON `reserve_allocations` (`status`);--> statement-breakpoint
CREATE INDEX `reserve_allocations_created_at_idx` ON `reserve_allocations` (`createdAt`);--> statement-breakpoint
CREATE INDEX `reserve_deposits_account_idx` ON `reserve_deposits` (`reserveAccountId`);--> statement-breakpoint
CREATE INDEX `reserve_deposits_currency_idx` ON `reserve_deposits` (`currency`);--> statement-breakpoint
CREATE INDEX `reserve_deposits_status_idx` ON `reserve_deposits` (`status`);--> statement-breakpoint
CREATE INDEX `reserve_deposits_created_at_idx` ON `reserve_deposits` (`createdAt`);--> statement-breakpoint
CREATE INDEX `reserve_transactions_account_idx` ON `reserve_transactions` (`reserveAccountId`);--> statement-breakpoint
CREATE INDEX `reserve_transactions_currency_idx` ON `reserve_transactions` (`currency`);--> statement-breakpoint
CREATE INDEX `reserve_transactions_reference_idx` ON `reserve_transactions` (`referenceType`,`referenceId`);--> statement-breakpoint
CREATE INDEX `reserve_transactions_created_at_idx` ON `reserve_transactions` (`createdAt`);--> statement-breakpoint
ALTER TABLE `buyer_remittances` ADD CONSTRAINT `buyer_remittances_reviewedByAdminId_admin_accounts_id_fk` FOREIGN KEY (`reviewedByAdminId`) REFERENCES `admin_accounts`(`id`) ON DELETE restrict ON UPDATE no action;
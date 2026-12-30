CREATE TABLE `portal_password_resets` (
  `id` int AUTO_INCREMENT NOT NULL,
  `accountId` int NOT NULL,
  `tokenHash` varchar(64) NOT NULL,
  `expiresAt` timestamp NOT NULL,
  `usedAt` timestamp NULL,
  `createdAt` timestamp NOT NULL DEFAULT (now()),
  CONSTRAINT `portal_password_resets_id` PRIMARY KEY(`id`),
  CONSTRAINT `portal_password_resets_tokenHash_unique` UNIQUE(`tokenHash`)
);
--> statement-breakpoint
ALTER TABLE `portal_password_resets`
  ADD CONSTRAINT `portal_password_resets_accountId_portal_accounts_id_fk`
  FOREIGN KEY (`accountId`) REFERENCES `portal_accounts`(`id`)
  ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX `portal_password_resets_account_idx`
  ON `portal_password_resets` (`accountId`);
--> statement-breakpoint
CREATE INDEX `portal_password_resets_expiry_idx`
  ON `portal_password_resets` (`expiresAt`);
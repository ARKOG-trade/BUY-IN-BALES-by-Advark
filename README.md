# BUY-IN-BALES-by-Advark
this is a website designed for  BUY IN BALES. An advark subsidiary. Advark has full control.

## Existing live deployment

[BUY IN BALES by Advark](https://buyinbales-k6cyigpr.manus.space) is the current live deployment. The marketplace redesign is being prepared in Preview; it is not published automatically.

## Project overview

BUY IN BALES by Advark is a marketplace for okrika bales, connecting suppliers, local retailers, thrifters, and buyers. The marketplace flow is designed to show real supplier listings and NGN prices, support guest order requests, and offer a retailer-backed fixed-return option.

## Business workflow

- The first page is the bale marketplace, with published stock, prices, seller/location details, and Add to cart.
- Retailer and supplier registration are separate. Retailers provide business name, retailer name, and physical store location, then wait for approval before receiving funded bales. Suppliers provide company name, physical location, CEO name, and business contact details, then publish their own listings and prices.
- Guest checkout creates an NGN bank-transfer order only after the buyer selects Direct Bank Transfer. Stock is held for one hour; customer notifications and receipts do not confirm payment. A Super Admin must verify the actual bank credit.
- The customer-facing payment method is currently Direct Bank Transfer only. Paystack endpoints, verification, callbacks, and reconciliation remain available for existing attempts but are not offered for new customer checkouts.
- Under the retailer-backed fixed-return option, the buyer's capital is returned plus a 50% return on the bale investment. That is a 150% total payout; for example, NGN 100,000 invested means NGN 150,000 total payout. The new flow does not offer a 60/40 split. Existing historical records are preserved.
- Retailers record bale sales/progress and buyer remittances. Existing wholesaler accounts and performance views remain available to their current users.

## Development

The web app uses React, Express, tRPC, Drizzle, and the managed MySQL database.

```sh
pnpm dev
pnpm check
pnpm test
pnpm build
```

The dev server honors `PORT` and defaults to `3000`. Apply reviewed, additive migrations with the repository's migration workflow. React application routes are declared in `client/src/App.tsx`.

Configure `BANK_TRANSFER_BANK_NAME` and `BANK_TRANSFER_ACCOUNT_NUMBER` in the server environment before enabling checkout. The account number must contain 6–34 digits. The beneficiary is displayed as **Advark Advertising and Marketing Ltd**. These settings are read-only in the customer checkout; no account details are embedded in source. Receipt uploads require the existing private Cloudflare R2 configuration.

Migration `0013_bank_transfer_checkout.sql` adds the provider marker and bank-transfer payment records. Generate or apply migrations only with the guarded test database configuration; do not run migrations against production as part of this change.

Do not seed fake listings or write test accounts/orders: development and production share the managed database. Supplier marketplace images are stored in Cloudflare R2, served through the application's `/marketplace-images/*` endpoint, and indexed in the database; large media does not belong in Git.

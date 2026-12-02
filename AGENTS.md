<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

- Shopify's archived state on `orders` is derived only through `shopifyArchivedFields` in `src/lib/shopify-webhook.server.ts`, and the Finance "Orders Paid" rule only through `src/lib/orders-paid.ts`. Why: webhook, backfill and UI must agree on one definition.
- `inventory.sku` is unique only among non-stale rows (partial index), and the refresh's matching rules live only in `src/lib/inventory-refresh-plan.ts`: stale rows are released first, and a SKU held by another live variant's row is skipped and reported, never merged. Why: renamed/deleted variants keep their historical SKU without blocking the live one. Never look up inventory by SKU assuming one row.
- `orders.payment_gateway` is derived only through `src/lib/payment-gateway.ts` (transactions decide for multi-method orders created on/after `TRANSACTION_GATEWAY_FROM_DATE`; older and single-method orders keep the legacy rule). Why: failed payment attempts must not label an order, and the owner ruled that earlier orders stay untouched.

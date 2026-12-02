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

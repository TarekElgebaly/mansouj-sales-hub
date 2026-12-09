// Upload a supplier invoice (image/PDF, or Excel/CSV converted to text in the
// browser) -> AI transcription -> deterministic matching/checks -> DRAFT invoice(s).
// One file may hold several invoices: one draft is created per invoice.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createFileRoute } from "@tanstack/react-router";
import { generateChatCompletion, GatewayError } from "@lovable.dev/ai-gateway";
import { requireRoles } from "@/lib/route-auth.server";
import { userScopedClient } from "@/lib/cfo-agent-tools.server";
import {
  EXTRACTION_PROMPT,
  invoiceChecks,
  matchLine,
  normKey,
  priceFlags,
  splitInvoices,
  type ExtractedInvoice,
  type InventoryRow,
  applySizeRule,
  type SizeRule,
} from "@/lib/supplier-invoice.server";

const MODEL = "google/gemini-3.8-flash";

export const Route = createFileRoute("/api/cfo/invoice-extract")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const auth = await requireRoles(request, ["admin", "finance"]);
        if (!auth.ok) return auth.response;
        const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
        const db: any = userScopedClient(token);
        const body = (await request.json().catch(() => ({}))) as {
          file_base64?: string;
          mime?: string;
          filename?: string;
          text?: string;
          supplier_id?: string;
          hint?: string; // the owner's chat message (may name the supplier)
          force?: boolean;
        };
        if (!body.file_base64 && !body.text)
          return Response.json({ error: "No file" }, { status: 400 });
        if ((body.file_base64?.length ?? 0) > 14_000_000)
          return Response.json({ error: "File too large (max ~10 MB)" }, { status: 413 });

        // 0. the same file sent again while its drafts are still open: reuse them
        //    (no second set of drafts, no second AI reading)
        const digest = await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(body.file_base64 ?? body.text ?? ""),
        );
        const file_hash = Array.from(new Uint8Array(digest))
          .map((b) => b.toString(16).padStart(2, "0"))
          .join("");
        if (!body.force) {
          const { data: open } = await db
            .from("fin_purchases")
            .select("id,supplier,supplier_id,invoice_number,amount,extraction,attachment_path")
            .eq("status", "draft")
            .eq("extraction->>file_hash", file_hash)
            .order("created_at");
          if (open?.length) {
            const drafts = [];
            for (const p of open) {
              const { data: ls } = await db
                .from("fin_purchase_lines")
                .select("match_status")
                .eq("purchase_id", p.id);
              const c = (k: string) => (ls ?? []).filter((l: any) => l.match_status === k).length;
              drafts.push({
                purchase_id: p.id,
                supplier: p.supplier_id ? p.supplier : null,
                invoice_number: p.invoice_number,
                total: Number(p.amount),
                issues: p.extraction?.issues ?? [],
                price_flags: p.extraction?.price_flags ?? [],
                lines: (ls ?? []).length,
                matched: c("matched") + c("approved"),
                ambiguous: c("ambiguous"),
                unmatched: c("unmatched"),
                reused: true,
              });
            }
            return Response.json({
              ...drafts[0],
              drafts,
              attachment_path: open[0].attachment_path,
              reused: true,
            });
          }
        }

        // 1. keep the original attachment
        let attachment_path: string | null = null;
        if (body.file_base64) {
          const bytes = Uint8Array.from(atob(body.file_base64), (c) => c.charCodeAt(0));
          attachment_path = `${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}-${(body.filename ?? "invoice").replace(/[^\w.-]+/g, "_")}`;
          const up = await auth.supabaseAdmin.storage
            .from("supplier-invoices")
            .upload(attachment_path, bytes, {
              contentType: body.mime ?? "application/octet-stream",
            });
          if (up.error)
            return Response.json({ error: `upload: ${up.error.message}` }, { status: 500 });
        }

        // 2. AI transcription (only reading the document)
        const content: any[] = [{ type: "text", text: EXTRACTION_PROMPT }];
        if (body.text)
          content.push({
            type: "text",
            text: `Invoice content (from spreadsheet):\n${body.text.slice(0, 60000)}`,
          });
        if (body.file_base64)
          content.push({
            type: "image_url",
            image_url: { url: `data:${body.mime ?? "image/jpeg"};base64,${body.file_base64}` },
          });
        let invoices: ExtractedInvoice[];
        try {
          const res: any = await generateChatCompletion(
            {
              model: MODEL,
              messages: [{ role: "user", content }] as any,
              response_format: { type: "json_object" },
            } as any,
            { maxRetries: 0 },
          );
          const raw = String(res.choices?.[0]?.message?.content ?? "{}")
            .replace(/^```(json)?|```$/g, "")
            .trim();
          invoices = splitInvoices(JSON.parse(raw));
        } catch (e) {
          if (e instanceof GatewayError && e.httpStatus === 402)
            return Response.json({ error: "AI credits exhausted" }, { status: 402 });
          return Response.json(
            {
              error: `Could not read the invoice: ${e instanceof Error ? e.message : String(e)}`,
              attachment_path,
            },
            { status: 502 },
          );
        }
        if (!invoices.length)
          return Response.json(
            { error: "No invoice found in the file", attachment_path },
            { status: 422 },
          );

        // 3. supplier, duplicates, matching, checks (deterministic) — per invoice
        const { data: suppliers } = await db
          .from("fin_suppliers")
          .select("id,name,name_ar,payment_terms_days");
        const findSupplier = (name?: string | null) => {
          if (body.supplier_id)
            return (suppliers ?? []).find((s: any) => s.id === body.supplier_id);
          const sname = normKey(name);
          return (suppliers ?? []).find(
            (s: any) =>
              sname &&
              (sname.includes(normKey(s.name)) ||
                (s.name_ar && sname.includes(normKey(s.name_ar))) ||
                normKey(s.name).includes(sname)),
          );
        };
        const { data: inventory } = await db
          .from("inventory")
          .select(
            "sku,product_name,variant_name,size,color,inventory_item_id,shopify_variant_id,shopify_product_type",
          )
          .eq("is_shopify_stale", false)
          .not("sku", "is", null)
          .limit(5000);
        const knowledge = new Map<string, any>();
        const supplierKnowledge = async (sid: string) => {
          if (knowledge.has(sid)) return knowledge.get(sid);
          const [m, r, ap, hist] = await Promise.all([
            db
              .from("fin_supplier_sku_map")
              .select("supplier_key,sku,inventory_item_id")
              .eq("supplier_id", sid),
            db
              .from("fin_supplier_size_rules")
              .select("product_keyword,from_size,to_size,sku")
              .eq("supplier_id", sid)
              .eq("active", true),
            db.from("fin_supplier_approved_prices").select("sku,unit_cost").eq("supplier_id", sid),
            db
              .from("fin_purchase_cost_history")
              .select("sku,unit_cost,purchase_date")
              .order("purchase_date", { ascending: false })
              .limit(2000),
          ]);
          const last = new Map<string, number>();
          for (const h of hist.data ?? [])
            if (!last.has(h.sku)) last.set(h.sku, Number(h.unit_cost));
          const k = {
            map: new Map<string, { sku: string; inventory_item_id: string | null }>(
              (m.data ?? []).map((x: any) => [x.supplier_key, x]),
            ),
            rules: (r.data ?? []) as SizeRule[],
            approved: new Map<string, number>(
              (ap.data ?? []).map((x: any) => [x.sku, Number(x.unit_cost)]),
            ),
            last,
          };
          knowledge.set(sid, k);
          return k;
        };

        // When the supplier's name is not printed: the owner's own message, then the
        // owner-approved product rules (only if exactly one supplier's rules fit every line).
        const { data: allRules } = await db
          .from("fin_supplier_size_rules")
          .select("supplier_id,product_keyword,from_size,to_size,sku")
          .eq("active", true);
        const inferSupplier = (inv: ExtractedInvoice) => {
          const hint = normKey(body.hint);
          const named = (suppliers ?? []).filter(
            (s: any) =>
              hint &&
              (hint.includes(normKey(s.name)) || (s.name_ar && hint.includes(normKey(s.name_ar)))),
          );
          if (named.length === 1) return { s: named[0], via: "owner_message" };
          const lines = inv.lines ?? [];
          if (!lines.length) return null;
          const fits = (suppliers ?? []).filter((s: any) => {
            const rules = (allRules ?? []).filter((r: any) => r.supplier_id === s.id) as SizeRule[];
            return rules.length && lines.every((l) => applySizeRule(l, rules));
          });
          return fits.length === 1 ? { s: fits[0], via: "product_rules" } : null;
        };

        const drafts: any[] = [];
        for (const extracted of invoices) {
          let supplier = findSupplier(extracted.supplier_name);
          let supplierVia: string | null = supplier ? "printed_name" : null;
          if (!supplier) {
            const inf = inferSupplier(extracted);
            if (inf) {
              supplier = inf.s;
              supplierVia = inf.via;
            }
          }
          if (supplier && extracted.invoice_number && !body.force) {
            const { data: dup } = await db
              .from("fin_purchases")
              .select("id,status,purchase_date,amount")
              .eq("supplier_id", supplier.id)
              .ilike("invoice_number", extracted.invoice_number)
              .neq("status", "cancelled")
              .limit(1);
            if (dup?.length) {
              drafts.push({
                duplicate: dup[0],
                invoice_number: extracted.invoice_number,
                error: "Duplicate invoice: this supplier invoice number already exists",
              });
              continue;
            }
          }
          const k = supplier
            ? await supplierKnowledge(supplier.id)
            : { map: new Map(), rules: [], approved: new Map(), last: new Map() };
          const checks = invoiceChecks(extracted);
          const lines = (extracted.lines ?? []).map((l, i) => {
            const m = matchLine(l, (inventory ?? []) as InventoryRow[], k.map, k.rules);
            return {
              line_no: i + 1,
              supplier_description: l.description ?? null,
              sku: m.sku,
              inventory_item_id: m.inv?.inventory_item_id ?? null,
              shopify_variant_id: m.inv?.shopify_variant_id ?? null,
              product_type: l.product_type ?? m.inv?.shopify_product_type ?? null,
              size: l.size ?? null,
              color: l.color ?? null,
              quantity: l.quantity ?? 0,
              unit_cost: l.unit_cost ?? null,
              discount: l.discount ?? 0,
              tax: l.tax ?? 0,
              line_total:
                l.line_total ??
                (l.quantity != null && l.unit_cost != null
                  ? Math.round(l.quantity * l.unit_cost * 100) / 100
                  : null),
              match_status: m.status,
              match_candidates: m.candidates.length ? m.candidates : null,
              _via: m.via,
            };
          });
          const flags = priceFlags(lines, k.approved, k.last);
          const issues = [...checks.issues];
          if (supplierVia === "product_rules")
            issues.push(
              `supplier name not printed: recognized as ${supplier.name} from its approved product rules — confirm`,
            );
          if (!extracted.invoice_number)
            issues.push("invoice number not readable: type it before posting");
          const { data: purchase, error: pErr } = await db
            .from("fin_purchases")
            .insert({
              supplier: supplier?.name ?? extracted.supplier_name ?? "Unknown supplier",
              supplier_id: supplier?.id ?? null,
              invoice_number: extracted.invoice_number ?? null,
              purchase_date: extracted.invoice_date ?? new Date().toISOString().slice(0, 10),
              due_date: extracted.due_date ?? null,
              amount: extracted.total ?? checks.linesSum,
              subtotal: extracted.subtotal ?? null,
              discount_total: extracted.discount_total ?? null,
              tax_total: extracted.tax_total ?? null,
              payment_terms: extracted.payment_terms ?? null,
              attachment_path,
              source: "ai_extract",
              status: "draft",
              extraction: {
                model: MODEL,
                raw: extracted,
                issues,
                price_flags: flags,
                matched_via: lines.map((l) => l._via),
                supplier_matched: !!supplier,
                supplier_via: supplierVia,
                total_missing: extracted.total == null,
                date_missing: !extracted.invoice_date,
                invoices_in_file: invoices.length,
                file_hash,
              },
            })
            .select("id")
            .single();
          if (pErr) return Response.json({ error: pErr.message, extracted }, { status: 500 });
          if (lines.length) {
            const { error } = await db
              .from("fin_purchase_lines")
              .insert(lines.map(({ _via, ...l }) => ({ ...l, purchase_id: purchase.id })));
            if (error)
              return Response.json(
                { error: error.message, purchase_id: purchase.id },
                { status: 500 },
              );
          }
          drafts.push({
            purchase_id: purchase.id,
            supplier: supplier?.name ?? null,
            invoice_number: extracted.invoice_number ?? null,
            total: extracted.total ?? checks.linesSum,
            issues,
            price_flags: flags,
            lines: lines.length,
            matched: lines.filter((l) => l.match_status === "matched").length,
            ambiguous: lines.filter((l) => l.match_status === "ambiguous").length,
            unmatched: lines.filter((l) => l.match_status === "unmatched").length,
          });
        }
        const first = drafts.find((d) => d.purchase_id);
        if (!first && drafts.length && drafts.every((d) => d.duplicate))
          return Response.json({ ...drafts[0], drafts, attachment_path }, { status: 409 });
        // legacy single-draft fields kept for existing callers
        return Response.json({ ...(first ?? {}), drafts, attachment_path });
      },
    },
  },
});

// Upload a supplier invoice (image/PDF, or Excel/CSV converted to text in the
// browser) -> AI transcription -> deterministic matching/checks -> DRAFT invoice.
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
  type ExtractedInvoice,
  type InventoryRow,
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
          force?: boolean;
        };
        if (!body.file_base64 && !body.text)
          return Response.json({ error: "No file" }, { status: 400 });
        if ((body.file_base64?.length ?? 0) > 14_000_000)
          return Response.json({ error: "File too large (max ~10 MB)" }, { status: 413 });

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
        let extracted: ExtractedInvoice;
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
          extracted = JSON.parse(raw);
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

        // 3. supplier, duplicates, matching, checks (deterministic)
        const { data: suppliers } = await db
          .from("fin_suppliers")
          .select("id,name,name_ar,payment_terms_days");
        const sname = normKey(extracted.supplier_name);
        const supplier = body.supplier_id
          ? (suppliers ?? []).find((s: any) => s.id === body.supplier_id)
          : (suppliers ?? []).find(
              (s: any) =>
                sname &&
                (sname.includes(normKey(s.name)) ||
                  (s.name_ar && sname.includes(normKey(s.name_ar))) ||
                  normKey(s.name).includes(sname)),
            );
        if (supplier && extracted.invoice_number && !body.force) {
          const { data: dup } = await db
            .from("fin_purchases")
            .select("id,status,purchase_date,amount")
            .eq("supplier_id", supplier.id)
            .ilike("invoice_number", extracted.invoice_number)
            .neq("status", "cancelled")
            .limit(1);
          if (dup?.length)
            return Response.json(
              {
                duplicate: dup[0],
                extracted,
                attachment_path,
                error: "Duplicate invoice: this supplier invoice number already exists",
              },
              { status: 409 },
            );
        }
        const { data: inventory } = await db
          .from("inventory")
          .select(
            "sku,product_name,variant_name,size,color,inventory_item_id,shopify_variant_id,shopify_product_type",
          )
          .eq("is_shopify_stale", false)
          .not("sku", "is", null)
          .limit(5000);
        const mapRows = supplier
          ? ((
              await db
                .from("fin_supplier_sku_map")
                .select("supplier_key,sku,inventory_item_id")
                .eq("supplier_id", supplier.id)
            ).data ?? [])
          : [];
        const map = new Map<string, { sku: string; inventory_item_id: string | null }>(
          mapRows.map((m: any) => [m.supplier_key, m]),
        );
        const checks = invoiceChecks(extracted);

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
              issues: checks.issues,
              supplier_matched: !!supplier,
              total_missing: extracted.total == null,
              date_missing: !extracted.invoice_date,
            },
          })
          .select("id")
          .single();
        if (pErr) return Response.json({ error: pErr.message, extracted }, { status: 500 });

        const lines = (extracted.lines ?? []).map((l, i) => {
          const m = matchLine(l, (inventory ?? []) as InventoryRow[], map);
          return {
            purchase_id: purchase.id,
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
          };
        });
        if (lines.length) {
          const { error } = await db.from("fin_purchase_lines").insert(lines);
          if (error)
            return Response.json(
              { error: error.message, purchase_id: purchase.id },
              { status: 500 },
            );
        }
        return Response.json({
          purchase_id: purchase.id,
          supplier: supplier?.name ?? null,
          issues: checks.issues,
          lines: lines.length,
          matched: lines.filter((l) => l.match_status === "matched").length,
          ambiguous: lines.filter((l) => l.match_status === "ambiguous").length,
          unmatched: lines.filter((l) => l.match_status === "unmatched").length,
        });
      },
    },
  },
});

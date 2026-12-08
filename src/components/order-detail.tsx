import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CONFIRMATION_STATUSES, LEGACY_ORDER_STATUSES, ORDER_STATUSES, egp } from "@/lib/format";
import { toast } from "sonner";
import { saveOrderCosts } from "@/lib/order-costs";
import { ProductThumb } from "@/components/product-thumb";
import { useProductMedia } from "@/hooks/use-product-media";
import { calculateKashierFees } from "@/lib/kashier-fees";

function Info({ label, value }: { label: string; value: any }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-medium">{value}</div>
    </div>
  );
}

export function OrderDetail({
  order,
  items,
  itemsLoading = false,
  itemsError = null,
  restoringLineItems = false,
  onRestoreLineItems,
  onChanged,
  onRequestCancel,
  onDirtyChange,
}: {
  order: any;
  items: any[];
  itemsLoading?: boolean;
  itemsError?: string | null;
  restoringLineItems?: boolean;
  onRestoreLineItems?: () => void;
  onChanged?: () => void;
  /** Cancelling always goes through the cancellation form (reason, shipping, returns). */
  onRequestCancel?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [confirm, setConfirm] = useState(order.confirmation_status);
  const [status, setStatus] = useState(order.order_status);
  const [note, setNote] = useState(order.internal_notes ?? "");
  const [shippingCost, setShippingCost] = useState(String(order.shipping_cost ?? 0));
  const [packagingCost, setPackagingCost] = useState(String(order.packaging_cost ?? 0));
  const cancelled = status === "Cancelled";
  const dirty =
    confirm !== order.confirmation_status ||
    status !== order.order_status ||
    note !== (order.internal_notes ?? "") ||
    Number(shippingCost || 0) !== Number(order.shipping_cost ?? 0) ||
    Number(packagingCost || 0) !== Number(order.packaging_cost ?? 0);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    setConfirm(order.confirmation_status);
    setStatus(order.order_status);
  }, [order.confirmation_status, order.order_status]);
  const statusOptions = [
    ...ORDER_STATUSES,
    ...(LEGACY_ORDER_STATUSES as readonly string[]).filter((s) => s === order.order_status),
  ];
  const pickStatus = (v: string) => {
    if (v === "Cancelled" && order.order_status !== "Cancelled") {
      onRequestCancel?.();
      return;
    }
    setStatus(v);
  };
  const productMedia = useProductMedia(items);

  const save = async () => {
    const shipping = Number(shippingCost || 0);
    const packaging = Number(packagingCost || 0);
    if (!Number.isFinite(shipping) || shipping < 0)
      return toast.error("Shipping cost must be zero or more.");
    if (!Number.isFinite(packaging) || packaging < 0)
      return toast.error("Packaging cost must be zero or more.");
    const statusChanged =
      confirm !== order.confirmation_status ||
      status !== order.order_status ||
      note !== (order.internal_notes ?? "");
    const costsChanged =
      shipping !== Number(order.shipping_cost ?? 0) ||
      packaging !== Number(order.packaging_cost ?? 0);

    if (status === "Cancelled" && order.order_status !== "Cancelled") {
      return toast.error("الإلغاء بيتسجل من استمارة الإلغاء.");
    }
    const becameDelivered = status === "Delivered" && order.order_status !== "Delivered";
    try {
      if (statusChanged) {
        const { error } = await supabase
          .from("orders")
          .update({
            confirmation_status: confirm,
            order_status: status,
            delivered: status === "Delivered",
            internal_notes: note,
            ...(becameDelivered ? { collected_at: new Date().toISOString() } : {}),
          })
          .eq("id", order.id);
        if (error) throw error;

        await supabase.from("order_activity").insert({
          order_id: order.id,
          action: "updated",
          details: { confirm, status },
        });
      }

      if (costsChanged) {
        await saveOrderCosts({
          orderId: order.id,
          shippingCost: shipping,
          packagingCost: packaging,
          source: "order_details",
        });
      }

      toast.success("Saved");
      onChanged?.();
    } catch (error: any) {
      toast.error(error?.message || "Failed to save order.");
    }
  };

  const selling = order.total_selling_price ?? null;
  const shipping = Number(shippingCost || 0);
  const packaging = Number(packagingCost || 0);
  const kashierFees = calculateKashierFees(order, Number(selling ?? 0));
  const money = (v: number | null) =>
    v == null ? <span className="text-muted-foreground">—</span> : egp(v);

  return (
    <div className="space-y-4 mt-4">
      {cancelled && (
        <div className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3">
          <Badge variant="destructive">Cancelled</Badge>
          <span className="text-sm text-muted-foreground">
            Cancelled products remain visible below; shipping and packaging costs stay editable.
          </span>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label>Confirmation</Label>
          <Select value={confirm} onValueChange={setConfirm}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CONFIRMATION_STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {s}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label>Order status</Label>
          <Select value={status} onValueChange={pickStatus}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {statusOptions.map((s) => (
                <SelectItem
                  key={s}
                  value={s}
                  disabled={
                    s === "Cancelled" && !onRequestCancel && order.order_status !== "Cancelled"
                  }
                >
                  {s}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 text-sm">
        <Info label="Phone" value={order.phone} />
        <Info label="2nd phone" value={order.second_phone ?? "—"} />
        <Info label="City" value={order.city} />
        <Info label="Area" value={order.area} />
        <Info label="Payment" value={order.payment_gateway ?? "—"} />
        <Info label="Shipping" value={order.shipping_company ?? "—"} />
      </div>
      <div>
        <Label>Full address</Label>
        <Input value={order.full_address ?? ""} readOnly />
      </div>
      <div>
        <Label>Internal notes</Label>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <Label>Shipping Cost</Label>
          <Input
            type="number"
            min={0}
            value={shippingCost}
            onChange={(e) => setShippingCost(e.target.value)}
          />
        </div>
        <div>
          <Label>Packaging Cost</Label>
          <Input
            type="number"
            min={0}
            value={packagingCost}
            onChange={(e) => setPackagingCost(e.target.value)}
          />
        </div>
      </div>

      <div>
        <Label className="mb-1 block">Items</Label>
        {itemsLoading ? (
          <div className="rounded-md border border-dashed p-4 text-sm text-muted-foreground text-center">
            Loading line items...
          </div>
        ) : itemsError ? (
          <div className="rounded-md border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive text-center">
            {itemsError}
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-md border border-dashed p-4 text-sm text-muted-foreground text-center space-y-3">
            <div>No line items found for this order.</div>
            {onRestoreLineItems && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onRestoreLineItems}
                disabled={restoringLineItems}
              >
                {restoringLineItems ? "Restoring..." : "Restore Line Items for Order"}
              </Button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead>SKU</TableHead>
                  <TableHead>Variant</TableHead>
                  <TableHead className="text-right">Qty</TableHead>
                  <TableHead className="text-right">Unit price</TableHead>
                  <TableHead className="text-right">Line total</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((it: any) => {
                  const qty = Number(it.quantity ?? 0);
                  const unitPrice =
                    it.unit_selling_price == null ? null : Number(it.unit_selling_price);
                  const lineTotal =
                    it.total_selling_price == null
                      ? unitPrice == null
                        ? null
                        : unitPrice * qty
                      : Number(it.total_selling_price);
                  const media = productMedia.byItemId.get(it.id);
                  const localVariant =
                    it.variant || [it.color, it.size].filter(Boolean).join(" · ");
                  const currentSku = it.sku || media?.sku;
                  const currentProductName = it.product_name || media?.productTitle;
                  const variantLabel = localVariant || media?.variantTitle;
                  return (
                    <TableRow key={it.id}>
                      <TableCell>
                        <div className="flex items-center gap-3">
                          <ProductThumb src={media?.imageUrl} alt={currentProductName} />
                          <div>
                            <div className="font-medium">{currentProductName ?? "—"}</div>
                            <div className="text-xs text-muted-foreground">
                              {variantLabel || "No variant"}
                            </div>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {currentSku && String(currentSku).trim() ? currentSku : "—"}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {variantLabel || "—"}
                      </TableCell>
                      <TableCell className="text-right">{qty}</TableCell>
                      <TableCell className="text-right">{money(unitPrice)}</TableCell>
                      <TableCell className="text-right">{money(lineTotal)}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

      <div>
        <Label className="mb-1 block">Order Summary</Label>
        <div className="grid grid-cols-2 gap-3 bg-muted/40 rounded-md p-3 text-sm">
          <Info label="Selling Price" value={money(selling)} />
          <Info label="Shipping Cost" value={money(shipping)} />
          <Info label="Packaging Cost" value={money(packaging)} />
          <Info label="Kashier Fees" value={money(kashierFees)} />
        </div>
      </div>

      <Button onClick={save} className="w-full">
        Save changes
      </Button>
    </div>
  );
}

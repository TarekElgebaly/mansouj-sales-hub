// Payroll: fixed monthly amounts, plus percentage-of-sales pay (Karim: 3.5% of the
// previous month's net sales). Amounts per month come from fin_payroll_month.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { egp } from "@/lib/format";
import { Pencil, Trash2, Plus, ArrowUp, ArrowDown } from "lucide-react";
import { toast } from "sonner";

/* eslint-disable @typescript-eslint/no-explicit-any */
const db = supabase as any;

type Employee = {
  id: string;
  name: string;
  role: string;
  monthly_salary: number;
  active: boolean;
  sort_order: number | null;
  pay_basis: "fixed" | "pct_prev_month_net_sales" | "pct_prev_month_delivered_sales";
  pay_rate: number | null;
};
type PayLine = {
  employee_id: string;
  amount: number;
  basis_month: string | null;
  basis_net_sales: number | null;
};

const thisMonth = () => new Date().toISOString().slice(0, 7);
const monthName = (ym: string) =>
  new Date(`${ym}-01T00:00:00`).toLocaleDateString("ar-EG", { month: "long", year: "numeric" });

export function PayrollTab() {
  const qc = useQueryClient();
  const [month, setMonth] = useState(thisMonth());
  const [editing, setEditing] = useState<Employee | null>(null);
  const [open, setOpen] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["employees"] });

  const { data: employees } = useQuery({
    queryKey: ["employees"],
    queryFn: async () => {
      const { data } = await db
        .from("employees")
        .select("*")
        .order("sort_order", { ascending: true, nullsFirst: false })
        .order("created_at");
      return (data ?? []) as Employee[];
    },
  });
  const { data: lines } = useQuery({
    queryKey: ["employees", "pay", month],
    queryFn: async () => {
      const { data, error } = await db.rpc("fin_payroll_month", { p_month: `${month}-01` });
      if (error) throw error;
      return (data ?? []) as PayLine[];
    },
  });

  const rows = employees ?? [];
  const pay = (id: string) => (lines ?? []).find((l) => l.employee_id === id);
  const total = (lines ?? []).reduce((s, l) => s + Number(l.amount || 0), 0);

  const toggleActive = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { error } = await db.from("employees").update({ active }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: refresh,
    onError: (e: Error) => toast.error(e.message),
  });
  const del = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await db.from("employees").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Deleted");
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const move = async (i: number, dir: -1 | 1) => {
    const a = rows[i],
      b = rows[i + dir];
    if (!a || !b) return;
    const ordered = rows.map((r, k) => ({ id: r.id, o: k + 1 }));
    ordered[i].o = i + dir + 1;
    ordered[i + dir].o = i + 1;
    for (const r of ordered) await db.from("employees").update({ sort_order: r.o }).eq("id", r.id);
    refresh();
  };

  return (
    <>
      <Card>
        <CardContent className="p-3 flex flex-wrap items-center gap-3">
          <Label className="text-xs">الشهر</Label>
          <Input
            type="month"
            className="w-40"
            value={month}
            onChange={(e) => e.target.value && setMonth(e.target.value)}
          />
          <div className="text-sm text-muted-foreground">
            مرتبات {monthName(month)}:{" "}
            <span className="font-semibold text-foreground">{egp(total)}</span>
          </div>
          <div className="ml-auto">
            <Button
              onClick={() => {
                setEditing(null);
                setOpen(true);
              }}
            >
              <Plus className="h-4 w-4 mr-1" /> إضافة
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className="mt-4">
        <CardContent className="p-0 overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-16"></TableHead>
                <TableHead>الاسم</TableHead>
                <TableHead>الوظيفة</TableHead>
                <TableHead>طريقة الحساب</TableHead>
                <TableHead className="text-right">مرتب {monthName(month)}</TableHead>
                <TableHead>الحالة</TableHead>
                <TableHead className="w-24"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((e, i) => {
                const p = pay(e.id);
                return (
                  <TableRow key={e.id}>
                    <TableCell className="whitespace-nowrap">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        disabled={i === 0}
                        onClick={() => move(i, -1)}
                      >
                        <ArrowUp className="h-3 w-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        disabled={i === rows.length - 1}
                        onClick={() => move(i, 1)}
                      >
                        <ArrowDown className="h-3 w-3" />
                      </Button>
                    </TableCell>
                    <TableCell className="font-medium">{e.name}</TableCell>
                    <TableCell>{e.role}</TableCell>
                    <TableCell className="text-xs">
                      {e.pay_basis === "pct_prev_month_net_sales" ? (
                        <>
                          {((e.pay_rate ?? 0) * 100).toFixed(2).replace(/\.?0+$/, "")}% من صافي
                          مبيعات{" "}
                          {p?.basis_month ? monthName(p.basis_month.slice(0, 7)) : "الشهر السابق"}
                          {p?.basis_net_sales != null ? ` (${egp(Number(p.basis_net_sales))})` : ""}
                        </>
                      ) : (
                        "ثابت"
                      )}
                    </TableCell>
                    <TableCell className="text-right font-medium">
                      {e.active ? egp(Number(p?.amount ?? 0)) : "—"}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Switch
                          checked={e.active}
                          onCheckedChange={(v) => toggleActive.mutate({ id: e.id, active: v })}
                        />
                        <Badge variant={e.active ? "default" : "secondary"}>
                          {e.active ? "Active" : "Inactive"}
                        </Badge>
                      </div>
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => {
                          setEditing(e);
                          setOpen(true);
                        }}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => {
                          if (confirm(`Delete ${e.name}?`)) del.mutate(e.id);
                        }}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
              {rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-muted-foreground py-8">
                    No employees yet.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
            {rows.length > 0 && (
              <TableFooter>
                <TableRow>
                  <TableCell colSpan={4} className="font-semibold">
                    الإجمالي
                  </TableCell>
                  <TableCell className="text-right font-semibold">{egp(total)}</TableCell>
                  <TableCell colSpan={2} />
                </TableRow>
              </TableFooter>
            )}
          </Table>
        </CardContent>
      </Card>

      <EmployeeDialog
        open={open}
        onOpenChange={setOpen}
        editing={editing}
        nextOrder={rows.length + 1}
        onSaved={() => qc.invalidateQueries({ queryKey: ["employees"] })}
      />
    </>
  );
}

function EmployeeDialog({
  open,
  onOpenChange,
  editing,
  nextOrder,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  editing: Employee | null;
  nextOrder: number;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [salary, setSalary] = useState("");
  const [basis, setBasis] = useState<Employee["pay_basis"]>("fixed");
  const [ratePct, setRatePct] = useState("");
  const [active, setActive] = useState(true);

  const save = useMutation({
    mutationFn: async () => {
      const payload: any = {
        name,
        role,
        active,
        pay_basis: basis,
        monthly_salary:
          basis === "fixed" ? Number(salary || 0) : Number(editing?.monthly_salary ?? 0),
        pay_rate: basis === "fixed" ? null : Number(ratePct || 0) / 100,
      };
      const { error } = editing
        ? await db.from("employees").update(payload).eq("id", editing.id)
        : await db.from("employees").insert({ ...payload, sort_order: nextOrder });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Saved");
      onSaved();
      onOpenChange(false);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        onOpenChange(v);
        if (v) {
          setName(editing?.name ?? "");
          setRole(editing?.role ?? "");
          setSalary(editing ? String(editing.monthly_salary) : "");
          setBasis(editing?.pay_basis ?? "fixed");
          setRatePct(editing?.pay_rate != null ? String(Number(editing.pay_rate) * 100) : "");
          setActive(editing?.active ?? true);
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{editing ? "تعديل" : "إضافة"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>الاسم</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <Label>الوظيفة</Label>
            <Input value={role} onChange={(e) => setRole(e.target.value)} />
          </div>
          <div>
            <Label>طريقة الحساب</Label>
            <select
              className="h-9 w-full rounded-md border bg-background px-2 text-sm"
              value={basis}
              onChange={(e) => setBasis(e.target.value as Employee["pay_basis"])}
            >
              <option value="fixed">مبلغ ثابت شهري</option>
              <option value="pct_prev_month_delivered_sales">
                نسبة من مبيعات الشهر السابق المستلمة فعلًا (بدون مرتجعات)
              </option>
              <option value="pct_prev_month_net_sales">نسبة من صافي مبيعات الشهر السابق</option>
            </select>
          </div>
          {basis === "fixed" ? (
            <div>
              <Label>المبلغ الشهري (EGP)</Label>
              <Input
                type="number"
                step="0.01"
                value={salary}
                onChange={(e) => setSalary(e.target.value)}
              />
            </div>
          ) : (
            <div>
              <Label>النسبة %</Label>
              <Input
                type="number"
                step="0.01"
                value={ratePct}
                onChange={(e) => setRatePct(e.target.value)}
              />
            </div>
          )}
          <div className="flex items-center gap-2">
            <Switch checked={active} onCheckedChange={setActive} />
            <Label>Active</Label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => save.mutate()}
            disabled={save.isPending || !name || !role || (basis !== "fixed" && !ratePct)}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

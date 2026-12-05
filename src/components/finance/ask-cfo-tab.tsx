// Ask CFO: read-only answers from the financial engine, Egyptian Arabic or English.
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { askCfo, type CfoContext, type Lang } from "@/lib/ask-cfo";

type Msg = { role: "user" | "cfo"; lines: string[]; dir: "rtl" | "ltr"; meta?: string };

const SUGGESTIONS: Record<Lang, string[]> = {
  ar: ["كسبنا كام الشهر ده؟", "ليه أرباح الجيرسي قلت؟", "عندي كام فلوس في المخزون؟", "إيه الفلوس اللي لسه متحصلتش؟", "إيه المنتجات اللي محتاج أزود مخزونها؟", "لو اشتريت بضاعة بـ300 ألف جنيه، السيولة هتكفي؟", "إيه المشاكل المالية اللي محتاجة تدخلي النهارده؟", "قارن الشهر ده بالشهر اللي فات"],
  en: ["Profit this month", "Why did jersey profit drop?", "Inventory value", "What is still uncollected?", "What should I reorder?", "If I buy stock for 300k, is cash enough?", "What needs my attention today?", "Compare this month with last month"],
};

export function AskCfoTab() {
  const [lang, setLang] = useState<Lang>("ar");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [ctx, setCtx] = useState<CfoContext>(null);

  const ask = async (text: string) => {
    const question = text.trim();
    if (!question || busy) return;
    setQ("");
    setBusy(true);
    setMsgs((m) => [...m, { role: "user", lines: [question], dir: /[؀-ۿ]/.test(question) ? "rtl" : "ltr" }]);
    try {
      const history = [...msgs, { role: "user" as const, lines: [question], dir: "ltr" as const }]
        .map((m) => ({ role: m.role === "user" ? "user" : "assistant", content: m.lines.join("\n") }));
      const { data: sess } = await supabase.auth.getSession();
      const r = await fetch("/api/cfo/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${sess.session?.access_token ?? ""}` },
        body: JSON.stringify({ messages: history }),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.reply) {
        setMsgs((m) => [...m, { role: "cfo", lines: String(j.reply).split("\n"), dir: /[\u0600-\u06FF]/.test(j.reply) ? "rtl" : "ltr", meta: `AI · ${(j.tools_used ?? []).join(", ") || "no tools"}` }]);
      } else {
        // AI unavailable (credits, rate limit, not configured): deterministic answers still work.
        const res = await askCfo(supabase, question, lang, ctx);
        setCtx(res.context);
        setMsgs((m) => [...m, { role: "cfo", lines: res.lines, dir: res.lang === "ar" ? "rtl" : "ltr", meta: `rules engine${j.error ? ` · AI: ${j.error}` : ""}` }]);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setMsgs((m) => [...m, { role: "cfo", lines: [lang === "ar" ? `حصلت مشكلة: ${msg}` : `Error: ${msg}`], dir: lang === "ar" ? "rtl" : "ltr" }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-2">
        <div>
          <CardTitle>{lang === "ar" ? "اسأل المدير المالي" : "Ask CFO"}</CardTitle>
          <CardDescription>
            {lang === "ar"
              ? "إجابات من محرك الحسابات مباشرة. قراءة فقط، ومفيش أي تعديل على البيانات."
              : "Answers come straight from the financial engine. Read-only."}
          </CardDescription>
        </div>
        <div className="flex gap-1">
          <Button size="sm" variant={lang === "ar" ? "default" : "outline"} onClick={() => setLang("ar")}>عربي</Button>
          <Button size="sm" variant={lang === "en" ? "default" : "outline"} onClick={() => setLang("en")}>EN</Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2" dir={lang === "ar" ? "rtl" : "ltr"}>
          {SUGGESTIONS[lang].map((s) => (
            <Button key={s} size="sm" variant="secondary" disabled={busy} onClick={() => ask(s)}>{s}</Button>
          ))}
        </div>
        <div className="space-y-2 max-h-[420px] overflow-y-auto">
          {msgs.map((m, i) => (
            <div key={i} dir={m.dir} className={`rounded-md p-3 text-sm ${m.role === "user" ? "bg-muted font-medium" : "border"}`}>
              {m.lines.map((l, j) => <div key={j} className="whitespace-pre-wrap">{l}</div>)}
              {m.meta ? <div className="mt-1 text-[10px] text-muted-foreground" dir="ltr">{m.meta}</div> : null}
            </div>
          ))}
          {busy ? <div className="text-sm text-muted-foreground">{lang === "ar" ? "بحسب..." : "Calculating..."}</div> : null}
        </div>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void ask(q); }}>
          <Input dir={lang === "ar" ? "rtl" : "ltr"} value={q} onChange={(e) => setQ(e.target.value)}
            placeholder={lang === "ar" ? "اسأل مثلاً: الربح في أكتوبر؟" : "e.g. profit in October?"} />
          <Button type="submit" disabled={busy || !q.trim()}>{lang === "ar" ? "اسأل" : "Ask"}</Button>
        </form>
      </CardContent>
    </Card>
  );
}

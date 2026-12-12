// سحب أكواد QR من موقع galtexstar.com القديم إلى galtex.de
// قراءة فقط من الموقع القديم — لا يعدّل ولا يحذف فيه أي شيء
import { createClient } from "@supabase/supabase-js";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const PAGE_LIMIT = 5000;
const TIME_BUDGET_MS = 45000;

function adminClient() {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !key) {
    throw new Error("إعدادات Supabase ناقصة على السيرفر");
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

async function legacyGet(params: string) {
  const url = (process.env.LEGACY_GALTEX_URL || "").trim();
  const key = (process.env.LEGACY_GALTEX_KEY || "").trim();
  if (!url || !key) {
    throw new Error("إعدادات الموقع القديم ناقصة على السيرفر");
  }
  const full = url + (url.includes("?") ? "&" : "?") + params;
  const response = await fetch(full, {
    headers: { "X-Dispatch-Key": key },
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error("الموقع القديم ردّ بحالة " + response.status);
  }
  return await response.json();
}

function authorized(request: Request) {
  const secret = (process.env.CRON_SECRET || "").trim();
  if (!secret) return false;
  const header = request.headers.get("authorization") || "";
  if (header === "Bearer " + secret) return true;
  try {
    return new URL(request.url).searchParams.get("secret") === secret;
  } catch {
    return false;
  }
}

async function runSync(fromStart: boolean) {
  const db = adminClient();
  let cursor = "";

  if (!fromStart) {
    const { data } = await db
      .from("legacy_qr_sync_state")
      .select("cursor_value")
      .eq("id", true)
      .maybeSingle();
    cursor = String(data?.cursor_value || "");
  }

  const startedAt = Date.now();
  let pages = 0;
  let received = 0;
  let saved = 0;
  let total = 0;
  let finished = false;

  while (Date.now() - startedAt < TIME_BUDGET_MS) {
    const query =
      "limit=" + PAGE_LIMIT + (cursor ? "&after=" + encodeURIComponent(cursor) : "");
    const page = await legacyGet(query);
    const rows: unknown[] = Array.isArray(page?.rows) ? page.rows : [];

    if (rows.length > 0) {
      const payload = rows.map((row) => {
        const pair = row as unknown[];
        return { h: String(pair?.[0] ?? ""), p: String(pair?.[1] ?? "") };
      });
      const { data, error } = await db.rpc("legacy_qr_upsert", {
        p_rows: payload,
        p_cursor: page?.next ? String(page.next) : cursor || null,
        p_note: fromStart ? "سحب كامل" : "سحب تلقائي",
      });
      if (error) {
        throw new Error(error.message);
      }
      received += Number(data?.received || 0);
      saved += Number(data?.saved || 0);
      total = Number(data?.total || total);
    }

    pages += 1;

    if (!page?.next) {
      finished = true;
      break;
    }
    cursor = String(page.next);
  }

  return {
    success: true,
    finished,
    pages,
    received,
    saved,
    total,
    seconds: Math.round((Date.now() - startedAt) / 1000),
    message: finished
      ? "اكتمل السحب"
      : "توقف مؤقتاً بعد " + pages + " دفعة — شغّله مرة ثانية ليكمل",
  };
}

async function handle(request: Request) {
  if (!authorized(request)) {
    return Response.json({ success: false, message: "غير مصرّح" }, { status: 401 });
  }

  let action = "sync";
  let fromStart = false;
  try {
    const params = new URL(request.url).searchParams;
    action = params.get("action") || "sync";
    fromStart = params.get("full") === "1";
  } catch {
    /* القيم الافتراضية */
  }

  try {
    if (action === "ping") {
      const ping = await legacyGet("ping=1");
      return Response.json({ success: true, legacy: ping });
    }

    if (action === "status") {
      const db = adminClient();
      const { data } = await db
        .from("legacy_qr_sync_state")
        .select("cursor_value, total_rows, last_run_at, last_message")
        .eq("id", true)
        .maybeSingle();
      const ping = await legacyGet("ping=1");
      return Response.json({
        success: true,
        here: Number(data?.total_rows || 0),
        there: Number(ping?.rows || 0),
        last_run_at: data?.last_run_at || null,
        last_message: data?.last_message || null,
      });
    }

    if (action === "sync") {
      return Response.json(await runSync(fromStart));
    }

    return Response.json({ success: false, message: "أمر غير معروف" }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "خطأ غير معروف";
    return Response.json({ success: false, message }, { status: 500 });
  }
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}

import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import {
  randomBytes,
  randomUUID,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import { queue, aggregate } from "./delivery.mjs";
import { call, check, rewrite } from "./providers.mjs";
const demo = process.env.RF_DEMO === "1",
  port = demo ? 18472 : 18471,
  host = "127.0.0.1:" + port;
const db = new DatabaseSync(demo ? ":memory:" : ".local.db");
const q = queue(db);
db.exec(
  "CREATE TABLE IF NOT EXISTS cursors(source text primary key, position integer)",
);
db.exec(`CREATE TABLE IF NOT EXISTS channels(id text primary key,name text,platform text,chat text,mode text,secret text,health text);
CREATE TABLE IF NOT EXISTS posts(source text,mid text,stamp integer,original text,primary key(source,mid));
CREATE TABLE IF NOT EXISTS drafts(id text primary key,source text,mid text,content text,ai integer,targets text,due integer,expires integer);`);
function secret(path) {
  if (!existsSync(path))
    writeFileSync(path, randomBytes(32).toString("hex"), {
      mode: 0o600,
      flag: "wx",
    });
  return readFileSync(path, "utf8").trim();
}
const password = demo ? "demo" : secret(".local.secret"),
  key = demo ? randomBytes(32) : Buffer.from(secret(".local.key"), "hex");
function seal(value) {
  let iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key, iv);
  return Buffer.concat([
    iv,
    cipher.update(value),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
}
function channel(id) {
  const c = db.prepare("SELECT * FROM channels WHERE id=?").get(id);
  if (!c) throw Error();
  const buf = Buffer.from(c.secret, "base64"),
    dec = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
  dec.setAuthTag(buf.subarray(-16));
  c.token = Buffer.concat([
    dec.update(buf.subarray(12, -16)),
    dec.final(),
  ]).toString();
  return c;
}
function save(c, health) {
  db.prepare("INSERT OR REPLACE INTO channels VALUES(?,?,?,?,?,?,?)").run(
    c.platform + ":" + c.chat,
    c.name,
    c.platform,
    c.chat,
    c.mode,
    seal(c.token),
    health,
  );
}
if (demo) {
  for (const [platform, name, mode, chat] of [
    ["Telegram", "تحریریه", "read", "1"],
    ["Bale", "باشگاه مخاطبان", "write", "2"],
    ["Eitaa", "اخبار روز", "write", "3"],
    ["Telegram", "خبرنامه", "write", "4"],
  ])
    save({ platform, name, mode, chat, token: "demo" }, "آزمایشی");
  db.prepare("INSERT INTO posts VALUES('Telegram:1','101',?,?)").run(
    Date.now(),
    "نشست طراحی محصول، پنجشنبه ساعت ۱۶ در کتابخانه مرکزی برگزار می‌شود. ورود برای همه آزاد است.",
  );
}
const sessions = new Map();
function requireThat(ok, msg) {
  if (!ok) throw new Error("!" + msg);
}
function validTargets(source, targets) {
  requireThat(
    Array.isArray(targets) &&
      targets.length &&
      new Set(targets).size === targets.length &&
      targets.every((id) => id !== source && channel(id).mode !== "read"),
    "مقصدها را بررسی کنید",
  );
}
async function api(b, res, session) {
  const { op, source, mid, targets, content, due } = b;
  if (op === "login") {
    requireThat(b.password === password, "رمز نادرست است");
    const id = randomUUID();
    sessions.set(id, Date.now() + 8 * 3600000);
    res.setHeader(
      "Set-Cookie",
      "rf" + port + "=" + id + "; HttpOnly; SameSite=Strict; Path=/",
    );
    return {};
  }
  requireThat(sessions.get(session) > Date.now(), "وارد شوید");
  if (op === "logout") {
    sessions.delete(session);
    return {};
  }
  if (op === "state") {
    const jobs = db.prepare("SELECT * FROM jobs ORDER BY id DESC").all();
    const groups = Object.groupBy(jobs, (j) => j.batch);
    return {
      demo,
      channels: db
        .prepare("SELECT id,name,platform,mode,health FROM channels")
        .all(),
      posts: db.prepare("SELECT * FROM posts ORDER BY stamp DESC").all(),
      jobs,
      summary: Object.fromEntries(
        Object.entries(groups).map(([id, list]) => [
          id,
          aggregate(list.map((j) => j.state)),
        ]),
      ),
      attempts: db.prepare("SELECT * FROM attempts ORDER BY id DESC").all(),
    };
  }
  if (op === "connect" && !demo) {
    requireThat(
      ["Telegram", "Bale", "Eitaa"].includes(b.platform) &&
        /^-?\d+$/.test(b.chat) &&
        ["read", "write", "both"].includes(b.mode) &&
        b.name.trim() &&
        b.name.length <= 60,
      "اطلاعات کانال صحیح نیست",
    );
    requireThat(
      b.platform !== "Eitaa" || b.mode === "write",
      "دریافت ایتا تأیید نشده است",
    );
    let health = await check(b);
    const cid = b.platform + ":" + b.chat;
    if (b.mode !== "write") {
      for (const { id } of db
        .prepare("SELECT id FROM channels WHERE mode != 'write'")
        .all()) {
        if (id !== cid && channel(id).token === b.token)
          throw Error("!برای هر مبدأ ربات اختصاصی لازم است");
      }
    }
    if (
      !db.prepare("SELECT id FROM channels WHERE id=?").get(cid) ||
      channel(cid).token !== b.token
    )
      db.prepare("DELETE FROM cursors WHERE source=?").run(cid);
    save(b, health);
    return { health };
  }
  if (op === "pull") {
    const c = channel(source);
    requireThat(c.mode !== "write", "این کانال مبدأ نیست");
    if (demo) return { count: 1 };
    await check(c);
    const offset =
      db.prepare("SELECT position FROM cursors WHERE source=?").get(source)
        ?.position ?? 0;
    let data = (await call(c, "getUpdates", { offset, limit: 100, timeout: 0 }))
      .body;
    requireThat(channel(source).token === c.token, "اتصال تغییر کرد");
    requireThat(
      data.ok && Array.isArray(data.result),
      "دریافت ممکن نشد؛ وب‌هوک و دسترسی را بررسی کنید",
    );
    let count = 0,
      skipped = 0;
    for (const u of data.result) {
      const m = u.channel_post ?? u.message;
      if (String(m?.chat?.id) !== c.chat) continue;
      if (!m.text || m.has_protected_content || !m.message_id) {
        skipped++;
        continue;
      }
      count += db
        .prepare("INSERT OR IGNORE INTO posts VALUES(?,?,?,?)")
        .run(source, String(m.message_id), m.date * 1000, m.text).changes;
    }
    const next = Math.max(
      offset,
      ...data.result
        .filter((u) => Number.isSafeInteger(u.update_id))
        .map((u) => u.update_id + 1),
    );
    db.prepare(
      "INSERT INTO cursors VALUES(?,?) ON CONFLICT(source) DO UPDATE SET position=max(position,excluded.position)",
    ).run(source, next);
    return { count, skipped };
  }
  if (op === "ai" || op === "preview") {
    const post = db
      .prepare("SELECT * FROM posts WHERE source=? AND mid=?")
      .get(source, mid);
    requireThat(
      post && channel(source).mode !== "write",
      "پیام معتبر انتخاب کنید",
    );
    if (op === "ai") return { text: await rewrite(post.original) };
    validTargets(source, targets);
    requireThat(
      typeof content === "string" && content.trim() && content.length <= 4096,
      "متن باید بین ۱ تا ۴۰۹۶ نویسه باشد",
    );
    requireThat(
      !due || (Number.isSafeInteger(due) && due > Date.now()),
      "زمان آینده را انتخاب کنید",
    );
    const id = randomUUID(),
      ai = content !== post.original ? 1 : 0;
    db.prepare("INSERT INTO drafts VALUES(?,?,?,?,?,?,?,?)").run(
      id,
      source,
      mid,
      content,
      ai,
      JSON.stringify(targets),
      due || 0,
      Date.now() + 900000,
    );
    return { id, content, ai, original: post.original, targets, source, due };
  }
  if (op === "publish") {
    const d = db.prepare("SELECT * FROM drafts WHERE id=?").get(b.id);
    requireThat(
      d && d.expires > Date.now() && (!d.due || d.due > Date.now()),
      "پیش‌نمایش را تازه کنید",
    );
    requireThat(
      b.confirm === true && (!d.ai || b.approved === true),
      "تأیید نسخه نهایی ضروری است",
    );
    d.targets = JSON.parse(d.targets);
    validTargets(d.source, d.targets);
    q.add({ ...d, batch: d.id, due: d.due || Date.now() });
    db.prepare("DELETE FROM drafts WHERE id=?").run(d.id);
    return {};
  }
  if (["retry", "cancel"].includes(op)) {
    requireThat(q.action(b.id, op), "وضعیت تغییر کرده است");
    return {};
  }
  throw Error();
}
async function send(job) {
  if (demo)
    return job.dest === "Eitaa:3"
      ? { status: 403, body: { ok: false } }
      : { simulation: true };
  const c = channel(job.dest);
  try {
    if (c.mode === "read") throw Error();
    const health = await check(c);
    db.prepare("UPDATE channels SET health=? WHERE id=?").run(health, c.id);
  } catch {
    db.prepare("UPDATE channels SET health='نیاز به بررسی' WHERE id=?").run(
      c.id,
    );
    return { status: 403, body: { ok: false } };
  }
  return call(c, "sendMessage", { chat_id: c.chat, text: job.content });
}
let busy = false;
const assets = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css"],
  "/font": [
    "node_modules/@fontsource/vazirmatn/files/vazirmatn-arabic-400-normal.woff2",
    "font/woff2",
  ],
};
createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  );
  try {
    if (req.headers.host !== host) throw Error();
    if (req.method === "GET" && Object.hasOwn(assets, req.url)) {
      const [file, type] = assets[req.url];
      res.setHeader("Content-Type", type);
      return res.end(readFileSync(file));
    }
    requireThat(
      req.url === "/api" &&
        req.method === "POST" &&
        req.headers.origin === "http://" + host &&
        req.headers["content-type"] === "application/json",
      "درخواست نامعتبر",
    );
    let raw = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 64000) throw Error();
    }
    const session = req.headers.cookie
      ?.split("; ")
      .find((x) => x.startsWith("rf" + port + "="))
      ?.split("=")[1];
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(await api(JSON.parse(raw), res, session)));
  } catch (e) {
    res.statusCode = 400;
    res.end(
      JSON.stringify({
        error: e.message.startsWith("!")
          ? e.message.slice(1)
          : "عملیات انجام نشد؛ دسترسی و اتصال سرویس را بررسی کنید",
      }),
    );
  }
}).listen(port, "127.0.0.1", () => {
  console.log("http://" + host);
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await q.tick(send);
    } finally {
      busy = false;
    }
  }, 700);
});

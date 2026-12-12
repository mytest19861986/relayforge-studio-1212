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
const sessions = new Map();
function requireThat(ok, msg) {
  if (!ok) throw new Error("!" + msg);
}

import { scryptSync, timingSafeEqual } from "node:crypto";
const directory = new DatabaseSync(demo ? ":memory:" : ".local.accounts.db");
directory.exec(`CREATE TABLE IF NOT EXISTS users(login text primary key,label text,hash text,enabled integer,created integer);
CREATE TABLE IF NOT EXISTS audit(stamp integer,actor text,action text,target text)`);
const spaces = new Map();
function hash(value, salt = randomUUID()) {
  return salt + ":" + scryptSync(value, salt, 32).toString("hex");
}
function add(login, label, value) {
  directory
    .prepare("INSERT INTO users VALUES(?,?,?,1,?)")
    .run(login, label, hash(value), Date.now());
}
const lookup = (login) =>
  directory.prepare("SELECT * FROM users WHERE login=?").get(login);
if (!lookup("admin")) add("admin", "مدیر سامانه", password);
if (demo) add("user", "سارا احمدی", "demo");
function record(actor, action, target = "") {
  directory
    .prepare("INSERT INTO audit VALUES(?,?,?,?)")
    .run(Date.now(), actor, action, target);
}
function verify(user, value) {
  return (
    user?.enabled &&
    typeof value === "string" &&
    timingSafeEqual(
      Buffer.from(user.hash),
      Buffer.from(hash(value, user.hash.split(":")[0])),
    )
  );
}
function space(login) {
  if (!spaces.has(login)) spaces.set(login, workspace(login));
  return spaces.get(login);
}
function accounts() {
  return directory
    .prepare("SELECT login,label,created,enabled FROM users ORDER BY created")
    .all();
}
const failures = new Map();
async function api(b, res, session) {
  const { op } = b;
  if (op === "login") {
    const login = b.login ?? "admin";
    const recent = (failures.get(login) || []).filter(
      (t) => t > Date.now() - 60000,
    );
    requireThat(recent.length < 8, "یک دقیقه دیگر تلاش کنید");
    const account = lookup(login);
    if (!verify(account, b.password)) {
      if (account) failures.set(login, [...recent, Date.now()]);
      throw Error("!اطلاعات ورود نامعتبر یا حساب غیرفعال است");
    }
    failures.delete(login);
    sessions.delete(session);
    const id = randomUUID();
    sessions.set(id, { login, until: Date.now() + 28800000 });
    res.setHeader(
      "Set-Cookie",
      "rf" + port + "=" + id + "; HttpOnly; SameSite=Strict; Path=/",
    );
    record(login, op);
    return {};
  }
  const auth = sessions.get(session);
  requireThat(auth?.until > Date.now(), "وارد شوید");
  const { login } = auth,
    admin = login === "admin",
    me = lookup(login);
  requireThat(me?.enabled && (!b.actor || b.actor === login), "وارد شوید");
  if (op === "logout") {
    sessions.delete(session);
    record(login, op);
    return {};
  }
  if (op === "state") {
    return {
      ...(await space(login).handle(b)),
      me: { login, label: me.label, admin },
      users: admin
        ? accounts().map((u) => ({ ...u, ...space(u.login).stats() }))
        : [],
      audit: directory
        .prepare(
          "SELECT * FROM audit WHERE actor=? OR ?=1 ORDER BY rowid DESC LIMIT 150",
        )
        .all(login, Number(admin)),
    };
  }
  if (["create", "toggle", "resetPassword", "profile"].includes(op)) {
    const self = op === "profile",
      target = self ? login : b.login;
    requireThat(self || admin, "دسترسی ندارید");
    requireThat(
      self ||
        (typeof target === "string" &&
          /^[a-z][a-z0-9_]{2,29}$/.test(target) &&
          target !== "admin"),
      "نام کاربری انگلیسی با ۳ تا ۳۰ حرف، عدد یا زیرخط وارد کنید",
    );
    const u = lookup(target);
    if (op === "create" || self)
      requireThat(
        typeof b.label === "string" && b.label.trim() && b.label.length <= 48,
        "نام نمایشی معتبر لازم است",
      );
    if (op === "create" || op === "resetPassword" || (self && b.password))
      requireThat(
        typeof b.password === "string" &&
          b.password.length >= 10 &&
          b.password.length <= 128,
        "رمز باید ۱۰ تا ۱۲۸ نویسه باشد",
      );
    if (op === "create") {
      requireThat(!u, "نام کاربری تکراری است");
      add(target, b.label.trim(), b.password);
    } else {
      requireThat(u, "حساب یافت نشد");
      if (op === "toggle")
        directory
          .prepare("UPDATE users SET enabled=1-enabled WHERE login=?")
          .run(target);
      else {
        if (self) {
          requireThat(verify(me, b.current), "رمز فعلی نادرست است");
          directory
            .prepare("UPDATE users SET label=? WHERE login=?")
            .run(b.label.trim(), target);
        }
        if (b.password)
          directory
            .prepare("UPDATE users SET hash=? WHERE login=?")
            .run(hash(b.password), target);
      }
      for (const [id, s] of sessions)
        if (s.login === target && id !== session) sessions.delete(id);
    }
    record(login, op, target);
    return {};
  }
  const result = await space(login).handle(b);
  if (op !== "preview") record(login, op);
  return result;
}
function workspace(login) {
  const db = new DatabaseSync(
    demo
      ? ":memory:"
      : login === "admin"
        ? ".local.db"
        : ".local.user." + login + ".db",
  );
  const q = queue(db);
  db.exec(
    "CREATE TABLE IF NOT EXISTS cursors(source text primary key, position integer)",
  );
  db.exec(`CREATE TABLE IF NOT EXISTS channels(id text primary key,name text,platform text,chat text,mode text,secret text,health text);
CREATE TABLE IF NOT EXISTS posts(source text,mid text,stamp integer,original text,primary key(source,mid));
CREATE TABLE IF NOT EXISTS drafts(id text primary key,source text,mid text,content text,ai integer,targets text,due integer,expires integer);`);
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
  if (demo) {
    const titles = [
      "راهنمای شرکت در رویداد طراحی",
      "معرفی کتاب‌های منتخب هفته",
      "برنامه کارگاه‌های زمستانی",
      "گزارش نشست ماهانه",
      "فراخوان ارسال مقاله",
      "پرسش و پاسخ با تحریریه",
      "مرور خبرهای فناوری",
    ];
    for (let day = 6; day >= 0; day--) {
      const count = [5, 8, 4, 7, 3, 6, 2][day];
      for (let i = 0; i < count; i++) {
        const dt = new Date();
        dt.setDate(dt.getDate() - day);
        const state = i === 2 ? "failed" : "simulated";
        db.prepare(
          "insert into jobs(source,mid,dest,content,due,state,detail,batch) values(?,?,?,?,?,?,?,?)",
        ).run(
          "Telegram:1",
          "sample" + day + i,
          ["Bale:2", "Telegram:4", "Eitaa:3"][i % 3],
          titles[(day + i) % 7],
          dt.getTime() - 60000 * (count - i),
          state,
          "نمونه تمرینی",
          "sample" + day + i,
        );
      }
    }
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
  async function handle(b) {
    const { op, source, mid, targets, content, due } = b;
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
      let data = (
        await call(c, "getUpdates", { offset, limit: 100, timeout: 0 })
      ).body;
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

  function stats() {
    const platforms = Object.fromEntries(
      db
        .prepare("SELECT platform,count(*) n FROM channels GROUP BY platform")
        .all()
        .map((row) => [row.platform, row.n]),
    );
    const days = db
      .prepare(
        "SELECT date(due/1000,'unixepoch','localtime') day,count(*) total,count(*) filter(where state in ('failed','unknown')) bad FROM jobs WHERE due BETWEEN ? AND ? AND state in ('sent','simulated','failed','unknown') GROUP BY day",
      )
      .all(Date.now() - 8 * 86400000, Date.now());
    return {
      platforms,
      days,
      ...db
        .prepare(
          "SELECT (SELECT count(*) FROM channels) channels,count(*) jobs,count(*) filter(where state='pending') pending,count(*) filter(where state in ('failed','unknown')) issues FROM jobs",
        )
        .get(),
    };
  }
  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      await q.tick(send);
    } finally {
      busy = false;
    }
  }
  return { handle, stats, tick };
}

const assets = {
  "/panel.js": ["panel.js", "text/javascript; charset=utf-8"],
  "/panel.css": ["panel.css", "text/css"],
  "/bold": [
    "node_modules/@fontsource/vazirmatn/files/vazirmatn-arabic-700-normal.woff2",
    "font/woff2",
  ],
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
    if (req.method === "GET" && /^[/]icons[/][a-z0-9-]+[.]svg$/.test(req.url)) {
      res.setHeader("Content-Type", "image/svg+xml");
      return res.end(readFileSync("node_modules/lucide-static" + req.url));
    }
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

  setInterval(() => {
    for (const u of accounts())
      if (u.enabled)
        space(u.login)
          .tick()
          .catch(() => record(u.login, "workerError"));
    for (const [id, s] of sessions)
      if (s.until <= Date.now()) sessions.delete(id);
  }, 700);
});

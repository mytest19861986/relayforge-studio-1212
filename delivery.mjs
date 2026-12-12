// GLM's status rules, normalized for the delivery worker.
export function aggregate(states) {
  if (!Array.isArray(states) || !states.length)
    throw new TypeError("Expected nonempty states");
  const unique = new Set(states);
  if (unique.has("pending") || unique.has("sending")) return "active";
  if (unique.has("unknown")) return "unknown";
  return unique.size > 1 ? "partial" : states[0];
}
export function classify(status, body) {
  const id = body?.result?.message_id;
  if (status === 200 && body?.ok === true && Number.isSafeInteger(id) && id > 0)
    return "sent";
  if ([400, 401, 403, 429].includes(status) && body?.ok === false)
    return "failed";
  return "unknown";
}
export function queue(db) {
  db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS jobs(id integer primary key, source text, mid text, dest text, content text,due integer, state text, detail text, batch text, unique(source,mid,dest));
CREATE TABLE IF NOT EXISTS attempts(id integer primary key, job integer, started integer, ended integer,state text,detail text);
UPDATE jobs SET state='unknown', detail='اجرای قبلی قطع شد؛ کانال را بررسی کنید' WHERE state='sending';
UPDATE attempts SET state='unknown' WHERE state='sending';`);
  function add({ source, mid, targets, content, due, batch }) {
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const dest of targets)
        db.prepare(
          "INSERT INTO jobs(source,mid,dest,content,due,state,batch) VALUES(?,?,?,?,?,'pending',?) ON CONFLICT(source,mid,dest) DO UPDATE SET content=excluded.content,due=excluded.due,state='pending',batch=excluded.batch WHERE jobs.state='cancelled'",
        ).run(source, mid, dest, content, due, batch);
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  function action(id, op) {
    return op === "retry"
      ? db
          .prepare(
            "UPDATE jobs SET state='pending',due=?,detail=NULL WHERE id=? AND state='failed'",
          )
          .run(Date.now(), id).changes
      : db
          .prepare(
            "UPDATE jobs SET state='cancelled' WHERE id=? AND state='pending'",
          )
          .run(id).changes;
  }
  async function tick(send) {
    const job = db
      .prepare(
        "UPDATE jobs SET state='sending' WHERE id=(SELECT id FROM jobs WHERE state='pending' AND due<=? ORDER BY due,id LIMIT 1) RETURNING *",
      )
      .get(Date.now());
    if (!job) return false;
    const aid = db
      .prepare("INSERT INTO attempts(job,started,state) VALUES(?,?,'sending')")
      .run(job.id, Date.now()).lastInsertRowid;
    let state = "unknown",
      detail = "پاسخ قطعی نیست؛ پیش از هر اقدام مقصد را بررسی کنید";
    try {
      let r = await send(job);
      state = classify(r.status, r.body);
      if (state === "sent") detail = "رسید " + r.body.result.message_id;
      if (state === "failed") detail = "رد درخواست • " + r.status;
      if (r.simulation) {
        state = "simulated";
        detail = "شبیه‌سازی، بدون ارسال";
      }
    } catch {}
    db.exec("BEGIN");
    db.prepare("UPDATE attempts SET ended=?,state=?,detail=? WHERE id=?").run(
      Date.now(),
      state,
      detail,
      aid,
    );
    db.prepare("UPDATE jobs SET state=?,detail=? WHERE id=?").run(
      state,
      detail,
      job.id,
    );
    db.exec("COMMIT");
    return true;
  }
  return { add, action, tick };
}

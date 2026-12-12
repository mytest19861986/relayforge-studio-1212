import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { queue, aggregate, classify } from "./delivery.mjs";
const draft = {
  source: "x",
  mid: "1",
  targets: ["a", "b"],
  content: "خبر",
  due: 0,
  batch: "batch",
};
const ok = { status: 200, body: { ok: true, result: { message_id: 92 } } };
const fail = { status: 403, body: { ok: false } };
function setup() {
  const db = new DatabaseSync(":memory:");
  return {
    db,
    q: queue(db),
    states: () =>
      db
        .prepare("select state from jobs order by id")
        .all()
        .map((r) => r.state),
  };
}
test("requires a receipt", () => {
  for (const [s, b] of [
    [200, {}],
    [500, fail.body],
    [200, { ok: true, result: { message_id: 0 } }],
    [undefined, null],
  ])
    assert.equal(classify(s, b), "unknown");
  assert.equal(classify(200, ok.body), "sent");
});
test("concurrent delivery and duplicate submission", async () => {
  let { q, states } = setup();
  q.add(draft);
  q.add({ ...draft, batch: "again" });
  const seen = [];
  const send = (j) => {
    seen.push(j.dest);
    return ok;
  };
  await Promise.all([q.tick(send), q.tick(send), q.tick(send)]);
  assert.deepEqual(seen, ["a", "b"]);
  assert.equal(aggregate(states()), "sent");
});
test("retry only confirmed failures", async () => {
  let { q, states } = setup();
  q.add(draft);
  await q.tick(() => ok);
  await q.tick(() => fail);
  assert.equal(aggregate(states()), "partial");
  assert.equal(q.action(1, "retry"), 0);
  assert.equal(q.action(2, "retry"), 1);
  let target;
  await q.tick((j) => {
    target = j.dest;
    return ok;
  });
  assert.equal(target, "b");
});
test("timeout preserves uncertainty", async () => {
  let { q, states } = setup();
  q.add(draft);
  await q.tick(() => {
    throw Error();
  });
  await q.tick(() => ok);
  assert.equal(aggregate(states()), "unknown");
  assert.equal(q.action(1, "retry"), 0);
});
test("recovery leaves interrupted dispatch unknown", async () => {
  let { db, q, states } = setup();
  q.add(draft);
  db.exec("update jobs set state='sending' where id=1");
  q = queue(db);
  await q.tick(() => ok);
  assert.deepEqual(states(), ["unknown", "sent"]);
});
test("schedule and cancellation", async () => {
  let { q, states } = setup();
  q.add({ ...draft, due: Date.now() + 60000 });
  assert.equal(await q.tick(() => ok), false);
  assert.equal(q.action(2, "cancel"), 1);
  assert.deepEqual(states(), ["pending", "cancelled"]);
});

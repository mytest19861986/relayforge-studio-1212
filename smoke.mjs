// Local isolated demo only. Never selects a real channel.
import assert from "node:assert/strict";
const origin = "http://127.0.0.1:18472";
let cookie = "";
async function api(op, args = {}, status = 200) {
  const r = await fetch(origin + "/api", {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ op, ...args }),
  });
  assert.equal(r.status, status, op);
  if (r.headers.has("set-cookie"))
    cookie = r.headers.get("set-cookie").split(";")[0];
  return r.json();
}
await api("state", {}, 400);
await api("login", { password: "demo" });
const state = await api("state");
assert.equal(state.demo, true);
const post = state.posts[0];
await api("preview", { ...post, content: "خبر", targets: [post.source] }, 400);
const d = await api("preview", {
  ...post,
  content: "خبر",
  targets: ["Telegram:4"],
  due: Date.now() + 60000,
});
await api("publish", { id: d.id, confirm: true }, 400);
await api("publish", { id: d.id, confirm: true, approved: true });
await api("publish", { id: d.id, confirm: true, approved: true }, 400);
const job = (await api("state")).jobs.find((j) => j.batch === d.id);
assert.equal(job.state, "pending");
await api("cancel", { id: job.id });
await api("retry", { id: job.id }, 400);
await api("logout");
await api("state", {}, 400);
console.log(
  "PASS demo login, authorization, targets, approval, replay, schedule, cancel, logout",
);
